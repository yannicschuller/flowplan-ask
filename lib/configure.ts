// POST /api/configure (README "Public API", "Configurator"): the website's
// feature configurator (flowplan#840, #841) sends what a person wrote about
// how they want to use Flowplan; Flo proposes which building blocks of the
// vendored catalogue (lib/feature-catalog.ts) to switch on or off. A fourth
// kind of model call besides the questions, the insight summary and the
// report draft – one per proposal, with its own fixed system prompt
// (lib/prompt-configure.ts), its own max_tokens and model
// (settings.configure) and its own budget reservation (lib/limits.ts
// reserveConfigure / settleConfigure). Protected like /api/ask from the docs:
// a proof-of-work session, the session's and the hashed address's limits,
// and only browser origins of ASK_CONFIGURE_ORIGINS. What goes to Anthropic:
// the block list, the questionnaire answers (ids validated against the
// catalogue) and the text with e-mail addresses, links, numbers and tokens
// masked – never the session, subject, address or time. The answer is
// untrusted: parsed strictly, only known switchable ids, booleans and short
// plain-text reasons survive. Neither the text nor the proposal is stored
// or logged (the Q&A log is only for questions).
import Anthropic from "@anthropic-ai/sdk";
import { config } from "./config";
import { HttpError, clientIp, json, readJson } from "./http";
import { LimitError, ipKey } from "./rate-limit";
import { sessionId } from "./session";
import { isBlocked, subjectKey } from "./subjects";
import { getSettings } from "./settings";
import { configureReservedNano, configuresLeftToday, recordRejection, reserveConfigure, settleConfigure } from "./limits";
import { ceilingNano, costNano } from "./models";
import { configureClaude, describeError } from "./claude";
import { CONFIGURE_LIMITS, configurePromptBytes, configureUserTurn, newBoundary, type ConfigureAnswers } from "./prompt-configure";
import { CATALOG, SWITCHABLE, SWITCHABLE_IDS, isCatalogLocale } from "./feature-catalog";
import { sanitizePlainText } from "./sanitize";
import { scrub } from "./qalog";
import { requireAllowedOrigin } from "./cors";
import { nextMonth, now } from "./clock";

export const CONFIGURE_MAX_BODY = 16 * 1024;
export const CONFIGURE_MAX_TEXT = 1000;

const INVISIBLE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f؜​-‏‪-‮⁠-⁩﻿]/g;
const cleanText = (s: string) => s.replace(/\r\n?/g, "\n").replace(INVISIBLE, "").trim();
// Links of any kind are not needed to describe how one works: masked, then
// the log's scrubber (e-mail addresses, numbers, IP addresses, tokens).
const URLISH = /\b(?:[a-z][a-z0-9+.-]{1,20}:\/\/|www\.)[^\s<>"'`]+/gi;
export const maskText = (s: string) => scrub(s.replace(URLISH, "[link]"));

export type ConfigureInput = { text: string; locale: string; answers: ConfigureAnswers };

// Validates the body; every problem is a 400 with its own code.
export function readConfigureInput(body: Record<string, unknown>): ConfigureInput {
  if (typeof body.text !== "string") throw new HttpError(400, "invalid_text", "text is required.");
  const text = cleanText(body.text);
  if (!text) throw new HttpError(400, "invalid_text", "text is empty.");
  if (text.length > CONFIGURE_MAX_TEXT) throw new HttpError(400, "too_long", `The text is longer than ${CONFIGURE_MAX_TEXT} characters.`, { max: CONFIGURE_MAX_TEXT });
  let locale = "en";
  if (body.locale !== undefined && body.locale !== null) {
    if (!isCatalogLocale(body.locale)) throw new HttpError(400, "invalid_locale", `locale must be one of ${CATALOG.locales.join(", ")}.`, { locales: CATALOG.locales });
    locale = body.locale;
  }
  const answers: ConfigureAnswers = {};
  if (body.answers !== undefined && body.answers !== null) {
    const a = body.answers;
    if (!a || typeof a !== "object" || Array.isArray(a)) throw new HttpError(400, "invalid_answers", "answers must be an object { questionId: [answerId, …] }.");
    for (const [qid, list] of Object.entries(a)) {
      const q = CATALOG.questions.find((x) => x.id === qid);
      if (!q) throw new HttpError(400, "invalid_answers", `Unknown question: ${qid.slice(0, 40)}.`);
      if (!Array.isArray(list) || !list.every((x) => typeof x === "string")) throw new HttpError(400, "invalid_answers", `answers.${q.id} must be a list of answer ids.`);
      const ids = [...new Set(list as string[])];
      const unknown = ids.find((id) => !q.answers.some((x) => x.id === id));
      if (unknown !== undefined) throw new HttpError(400, "invalid_answers", `Unknown answer for ${q.id}: ${unknown.slice(0, 40)}.`);
      if (!q.multiple && ids.length > 1) throw new HttpError(400, "invalid_answers", `${q.id} takes one answer.`);
      if (ids.length) answers[q.id] = ids;
    }
  }
  return { text, locale, answers };
}

export type ProposalBlock = { id: string; on: boolean; reason: string };
export type Proposal = { blocks: ProposalBlock[]; summary: string };

// The model's answer → a clean proposal, or null when it is no usable JSON
// object with a list of blocks. Unknown or fixed ids, entries without a
// boolean `on`, repeated ids and extra fields are dropped; reasons and the
// summary are plain text, bounded. Sorted in catalogue order.
export function parseProposal(text: string): Proposal | null {
  let s = (text || "").slice(0, 100_000).trim();
  const fence = /^```(?:json)?\s*([\s\S]*?)```$/i.exec(s);
  if (fence) s = fence[1].trim();
  if (!s.startsWith("{") || !s.endsWith("}")) return null;
  let v: unknown;
  try {
    v = JSON.parse(s);
  } catch {
    return null;
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (!Array.isArray(o.blocks)) return null;
  const byId = new Map<string, ProposalBlock>();
  for (const item of o.blocks.slice(0, 200)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const b = item as Record<string, unknown>;
    if (typeof b.id !== "string" || !SWITCHABLE_IDS.has(b.id) || byId.has(b.id) || typeof b.on !== "boolean") continue;
    byId.set(b.id, { id: b.id, on: b.on, reason: sanitizePlainText(b.reason, CONFIGURE_LIMITS.reason) });
  }
  const blocks = SWITCHABLE.filter((b) => byId.has(b.id)).map((b) => byId.get(b.id)!);
  return { blocks, summary: sanitizePlainText(o.summary, CONFIGURE_LIMITS.summary) };
}

// Whether the configurator may take a proposal right now (GET /api/status).
export const configureOn = () => {
  const s = getSettings();
  return s.enabled.global && s.configure.enabled && config.anthropicConfigured();
};

export async function configureRoute(request: Request): Promise<Response> {
  if (request.method !== "POST") throw new HttpError(405, "method_not_allowed", "Method not allowed.");
  requireAllowedOrigin(request, "configure");
  const body = await readJson(request, CONFIGURE_MAX_BODY);
  // The proof-of-work session of POST /api/session: the X-Ask-Session header
  // (as for /api/ask), or `proof` in the body.
  const sid = sessionId(request.headers.get("x-ask-session") ?? body.proof);
  if (!sid) throw new HttpError(401, "invalid_session", "Session token missing, invalid or expired – get a new one from POST /api/session.");
  const subject = subjectKey("docs", sid);
  const ip = ipKey(clientIp(request));
  const settings = getSettings();
  if (!settings.enabled.global || !settings.configure.enabled || !config.anthropicConfigured()) {
    recordRejection("configure", "off");
    throw new HttpError(503, "off", "Feature proposals are switched off right now.");
  }
  const input = readConfigureInput(body);
  // A blocked session is told it reached its limit (and nothing more).
  if (isBlocked(subject)) {
    recordRejection("configure", "subject");
    throw new LimitError("subject", nextMonth(now()));
  }

  const user = configureUserTurn({ text: maskText(input.text), answers: input.answers, locale: input.locale, boundary: newBoundary() });
  const { model, maxTokens } = settings.configure;
  const id = reserveConfigure({ settings, subject, ip, model, ceilingNano: ceilingNano(model, configurePromptBytes(user), maxTokens) });
  const started = performance.now();
  let reply;
  try {
    reply = await configureClaude({ model, maxTokens, user });
  } catch (error) {
    // As for a question: a timeout or a dropped connection may have been billed.
    const maybeBilled = !(error instanceof Anthropic.APIError) || error instanceof Anthropic.APIConnectionError;
    settleConfigure(id, { status: "error", error: "upstream", costNano: maybeBilled ? configureReservedNano(id) : 0, latencyMs: Math.round(performance.now() - started) });
    console.error("anthropic (configure):", describeError(error));
    throw new HttpError(502, "upstream", "Flo can't make a proposal right now – please try again in a moment.");
  }
  const usage = reply.usage;
  const outcome = {
    costNano: costNano(model, usage),
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
    cacheReadTokens: usage.cache_read_input_tokens,
    cacheWriteTokens: usage.cache_creation_input_tokens,
    latencyMs: Math.round(performance.now() - started),
  };
  const proposal = reply.stopReason === "refusal" || reply.stopReason === "max_tokens" ? null : parseProposal(reply.text);
  if (!proposal) {
    const error = reply.stopReason === "max_tokens" ? "max_tokens" : reply.stopReason === "refusal" ? "refusal" : "invalid_answer";
    settleConfigure(id, { status: "error", error, ...outcome });
    throw new HttpError(502, "no_proposal", "Flo could not make a proposal from this text – please use the questions instead.");
  }
  settleConfigure(id, { status: "ok", ...outcome });
  return json({
    blocks: proposal.blocks,
    summary: proposal.summary,
    catalogVersion: CATALOG.version,
    usage: { remainingToday: configuresLeftToday(settings, subject) },
  });
}

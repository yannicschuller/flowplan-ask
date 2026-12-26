// POST /api/bot/translate (README "Bot API", "Translations"): the Discord
// bot sends consecutive messages of one of the server's language channels
// and gets them in German, for the admin who reads along. A fifth kind of
// model call, with its own fixed system prompt (lib/prompt-translate.ts),
// its own caps per day and its own budget reservation (lib/limits.ts
// reserveTranslation / settleTranslation). What goes to Anthropic: only the
// texts, scrubbed like the Q&A log – never a name, a Discord id, a channel
// or a time. Neither the texts nor the translations are stored or logged.
import Anthropic from "@anthropic-ai/sdk";
import { config } from "./config";
import { HttpError, json } from "./http";
import { getSettings } from "./settings";
import { reserveTranslation, settleTranslation, translationReservedNano } from "./limits";
import { ceilingNano, costNano } from "./models";
import { describeError, translateClaude } from "./claude";
import { translatePromptBytes, translateUserTurn } from "./prompt-translate";
import { sanitizeAnswer } from "./sanitize";
import { scrub } from "./qalog";

export const TRANSLATE_LIMITS = { body: 64 * 1024, messages: 20, chars: 4000, answerChars: 8000 };

const INVISIBLE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

// The messages as sent by the bot: strings, oldest first.
export function readMessages(v: unknown): string[] {
  const L = TRANSLATE_LIMITS;
  if (!Array.isArray(v) || !v.length || v.length > L.messages || v.some((m) => typeof m !== "string"))
    throw new HttpError(400, "invalid_messages", `messages must be a list of 1 to ${L.messages} strings.`);
  const texts = (v as string[]).map((m) => scrub(m.replace(/\r\n?/g, "\n").replace(INVISIBLE, "")).trim());
  if (texts.some((t) => !t) || (v as string[]).reduce((n, t) => n + t.length, 0) > L.chars)
    throw new HttpError(400, "invalid_messages", `messages must not be empty and have at most ${L.chars} characters together.`);
  return texts;
}

// The model's answer → one entry per message: the German text, "" for a
// message that needs none, null for one the answer leaves out.
export function parseTranslations(text: string, count: number): (string | null)[] | null {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  const list = (v as { translations?: unknown } | null)?.translations;
  if (!Array.isArray(list)) return null;
  const out: (string | null)[] = Array.from({ length: count }, () => null);
  for (const entry of list) {
    const { n, german } = (entry ?? {}) as { n?: unknown; german?: unknown };
    if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > count || typeof german !== "string" || out[n - 1] !== null) continue;
    out[n - 1] = scrub(sanitizeAnswer(german.slice(0, TRANSLATE_LIMITS.answerChars), "de")).trim();
  }
  return out.every((t) => t === null) ? null : out;
}

export async function translate(body: Record<string, unknown>): Promise<Response> {
  const settings = getSettings();
  if (!settings.enabled.global || !settings.translate.enabled || !config.anthropicConfigured())
    throw new HttpError(503, "off", "Translations are switched off right now.");
  const texts = readMessages(body.messages);
  const user = translateUserTurn(texts);
  const { model, maxTokens } = settings.translate;
  const id = reserveTranslation({ settings, model, messages: texts.length, ceilingNano: ceilingNano(model, translatePromptBytes(user), maxTokens) });
  const started = performance.now();
  let reply;
  try {
    reply = await translateClaude({ model, maxTokens, user });
  } catch (error) {
    // As for a question: a timeout or a dropped connection may have been billed.
    const maybeBilled = !(error instanceof Anthropic.APIError) || error instanceof Anthropic.APIConnectionError;
    settleTranslation(id, { status: "error", error: "upstream", costNano: maybeBilled ? translationReservedNano(id) : 0, latencyMs: Math.round(performance.now() - started) });
    console.error("anthropic (translate):", describeError(error));
    throw new HttpError(502, "upstream", "The translation is not available right now.");
  }
  const usage = reply.usage;
  const outcome = {
    costNano: costNano(model, usage),
    inputTokens: usage.input_tokens + usage.cache_read_input_tokens + usage.cache_creation_input_tokens,
    outputTokens: usage.output_tokens,
    latencyMs: Math.round(performance.now() - started),
  };
  const cut = reply.stopReason === "refusal" || reply.stopReason === "max_tokens" ? reply.stopReason : null;
  const translations = cut ? null : parseTranslations(reply.text, texts.length);
  if (!translations) {
    settleTranslation(id, { status: "error", error: cut ?? "invalid_answer", ...outcome });
    throw new HttpError(502, "no_translation", "The messages could not be translated.");
  }
  settleTranslation(id, { status: "ok", ...outcome });
  return json({ translations });
}

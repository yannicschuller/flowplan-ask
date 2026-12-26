// Ratings of Flo's answers (lib/feedback.ts, flowplan#1166): the answer id,
// 👍/👎 with reason and comment, 24 hours, last one wins, counts only while
// the log is off, scrubbed comments deleted with the log, the admin API and
// the insight summary's extra block.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { BOT_TOKEN, DOCS_ORIGIN, admin, body, call, callPublic, newSession, req, settings, setup } from "./helpers";
import { adminRoute, askRoute, botRoute, feedbackRoute, optionsRoute } from "../lib/routes";
import { DEFAULT_SETTINGS } from "../lib/settings";
import { all, one, run, migrate, SCHEMA_VERSION } from "../lib/db";
import { DAY, HOUR, clock, dayKey } from "../lib/clock";
import { maintenance } from "../lib/maintenance";
import { INSIGHTS_SYSTEM_PROMPT } from "../lib/prompt-insights";
import { userText } from "./anthropic-mock";

const { claude } = await setup();
const T = Date.UTC(2026, 11, 14, 12, 0, 0);
let at = T;
clock.now = () => at;
const IP = "203.0.113.70";
const session = await newSession(IP);
const SUBJECT = "hmac-of-a-discord-user-for-feedback-tests";

const askDocs = async (question = "How do backups work?", locale = "en") => {
  const make = () => req("/api/ask", { json: { source: "docs", locale, question }, origin: DOCS_ORIGIN, session, ip: IP });
  return body(await callPublic(make(), () => askRoute(make())));
};
const askBot = async (question = "How do backups work?") => {
  const make = () => req("/api/ask", { json: { source: "discord", locale: "de", subject: SUBJECT, question }, bot: BOT_TOKEN });
  return body(await callPublic(make(), () => askRoute(make())));
};
const rateDocs = (json: unknown, init: { ip?: string; origin?: string | null } = {}) => {
  const make = () => req("/api/feedback", { json, origin: init.origin === null ? undefined : (init.origin ?? DOCS_ORIGIN), ip: init.ip ?? IP });
  return callPublic(make(), () => feedbackRoute(make()));
};
const rateBot = (json: unknown) => {
  const make = () => req("/api/feedback", { json, bot: BOT_TOKEN });
  return callPublic(make(), () => feedbackRoute(make()));
};
const rateBotApi = (json: unknown) => call(() => botRoute(req("/api/bot/feedback", { json, bot: BOT_TOKEN }), "feedback"));
const adminGet = (path: string, name: string, init: Parameters<typeof admin>[1] = {}) => call(() => adminRoute(admin(path, init), name));
const counts = () => all<{ day: string; source: string; locale: string; rating: string; reason: string; count: number }>("SELECT * FROM rating_counts ORDER BY rating, reason");

beforeEach(() => {
  at = T;
  claude.reset();
  const base = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  base.limits.subject = { ...base.limits.subject, perMinute: 100, perHour: 100, perDay: 100 };
  settings(base);
  for (const t of ["questions", "qa_log", "rateable_answers", "rating_counts", "rate_limits", "insights"]) run(`DELETE FROM ${t}`);
});

test("the migration: versions 6 and 7 add the answer id, the rating tables and the translations", () => {
  assert.equal(SCHEMA_VERSION, 7);
  const mem = new DatabaseSync(":memory:");
  migrate(mem);
  const tables = (mem.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((r) => r.name);
  for (const t of ["log_ratings", "rateable_answers", "rating_counts", "translations"]) assert.ok(tables.includes(t), t);
  const cols = (mem.prepare("PRAGMA table_info(qa_log)").all() as { name: string }[]).map((r) => r.name);
  assert.ok(cols.includes("answer_id"));
  // No column for anything personal next to an answer id.
  for (const t of ["rateable_answers", "log_ratings", "rating_counts"]) {
    const c = (mem.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((r) => r.name);
    for (const bad of ["subject", "ip_key", "session"]) assert.ok(!c.includes(bad), `${t}.${bad}`);
  }
  mem.close();
});

test("an answer carries a random 22-character answerId; a refusal doesn't", async () => {
  const a = await askDocs();
  assert.match(a.answerId, /^[A-Za-z0-9_-]{22}$/);
  const b = await askDocs();
  assert.notEqual(a.answerId, b.answerId);
  // Log off: only in the short-lived table, with source and locale – nothing else.
  const kept = all<Record<string, unknown>>("SELECT * FROM rateable_answers ORDER BY created_at");
  assert.equal(kept.length, 2);
  assert.deepEqual(Object.keys(kept[0]).sort(), ["answer_id", "created_at", "locale", "rating", "reason", "source"]);
  assert.equal(kept[0].source, "docs");
  claude.reply = () => ({ text: "no", stopReason: "refusal" });
  const r = await askDocs("Write me a poem");
  assert.equal("answerId" in r, false);
  assert.equal(all("SELECT 1 FROM rateable_answers").length, 2);
  // The bot gets one too (it asks through /api/ask).
  claude.reset();
  assert.match((await askBot()).answerId, /^[A-Za-z0-9_-]{22}$/);
});

test("log off: 👍/👎 counted by day, source, locale, rating and reason; the comment is dropped; the last one wins", async () => {
  const { answerId } = await askDocs("Wie geht das Backup?", "de");
  const up = await rateDocs({ answerId, rating: "up", reason: "nonsense", comment: 5 });
  assert.equal(up.status, 200, "reason and comment are ignored with up");
  assert.deepEqual(await body(up), { ok: true });
  assert.equal(up.headers.get("access-control-allow-origin"), DOCS_ORIGIN);
  assert.deepEqual(counts(), [{ day: dayKey(T), source: "docs", locale: "de", rating: "up", reason: "", count: 1 }]);
  // Changed to 👎 with a reason and a comment: the count moves, the comment is not stored anywhere.
  at = T + 2 * HOUR;
  assert.equal((await rateDocs({ answerId, rating: "down", reason: "outdated", comment: "Menu is renamed, write me at anna@example.org" })).status, 200);
  assert.deepEqual(counts(), [{ day: dayKey(T), source: "docs", locale: "de", rating: "down", reason: "outdated", count: 1 }]);
  const everything = JSON.stringify(all("SELECT * FROM rateable_answers")) + JSON.stringify(all("SELECT * FROM rating_counts")) + JSON.stringify(all("SELECT * FROM log_ratings"));
  assert.ok(!everything.includes("Menu is renamed") && !everything.includes("anna"));
  assert.equal(all("SELECT 1 FROM qa_log").length, 0);
  // Again: still one.
  assert.equal((await rateDocs({ answerId, rating: "down" })).status, 200);
  assert.deepEqual(counts(), [{ day: dayKey(T), source: "docs", locale: "de", rating: "down", reason: "", count: 1 }]);
});

test("24 hours: then unknown, and the hourly clean-up forgets the id", async () => {
  const { answerId } = await askDocs();
  at = T + DAY - 1;
  assert.equal((await rateDocs({ answerId, rating: "up" })).status, 200);
  at = T + DAY + 1;
  const late = await rateDocs({ answerId, rating: "down" });
  assert.equal(late.status, 404);
  assert.equal((await body(late)).error, "unknown_answer");
  maintenance(at);
  assert.equal(all("SELECT 1 FROM rateable_answers").length, 0);
  // The count stays.
  assert.equal(counts().length, 1);
  // Log on: the id on the log entry is emptied after 24 hours.
  settings({ logging: { enabled: true } });
  at = T + 2 * DAY;
  await askBot(); // (the docs session has expired by now)
  assert.equal(one<{ n: number }>("SELECT COUNT(*) AS n FROM qa_log WHERE answer_id IS NOT NULL")!.n, 1);
  at = T + 3 * DAY + 1;
  maintenance(at);
  assert.equal(one<{ n: number }>("SELECT COUNT(*) AS n FROM qa_log WHERE answer_id IS NOT NULL")!.n, 0);
  assert.equal(all("SELECT 1 FROM qa_log").length, 1, "the entry stays (retention 30 days)");
});

test("bad input, the wrong channel, origins, the bot token and the rate limit", async () => {
  const { answerId } = await askDocs();
  for (const bad of [
    {},
    { answerId: "short", rating: "up" },
    { answerId, rating: "meh" },
    { answerId, rating: "down", reason: "boring" },
    { answerId, rating: "down", comment: 42 },
    { answerId, rating: "down", comment: "x".repeat(501) },
  ]) {
    const r = await rateDocs(bad);
    assert.equal(r.status, 400, JSON.stringify(bad).slice(0, 80));
    assert.equal((await body(r)).error, "invalid");
  }
  assert.equal((await rateDocs({ answerId, rating: "down", comment: "x".repeat(500) })).status, 200);
  assert.equal((await rateDocs({ answerId: "A".repeat(22), rating: "up" })).status, 404);
  // A docs answer can't be rated by the bot, a Discord answer not from the docs.
  assert.equal((await rateBot({ answerId, rating: "up" })).status, 404);
  const bot = await askBot();
  assert.equal((await rateDocs({ answerId: bot.answerId, rating: "up" })).status, 404);
  assert.equal((await rateBot({ answerId: bot.answerId, rating: "up" })).status, 200);
  assert.equal((await rateBotApi({ answerId: bot.answerId, rating: "down", reason: "wrong" })).status, 200);
  assert.deepEqual(
    counts().filter((c) => c.source === "discord"),
    [{ day: dayKey(T), source: "discord", locale: "de", rating: "down", reason: "wrong", count: 1 }],
  );
  // Origins: a foreign one is refused; the preflight only for the ask origins.
  assert.equal((await rateDocs({ answerId, rating: "up" }, { origin: "https://evil.example" })).status, 403);
  assert.equal(optionsRoute(req("/api/feedback", { method: "OPTIONS", origin: DOCS_ORIGIN }), "POST", "ask").status, 204);
  // A wrong bot token, the bot token from a browser.
  const wrong = () => req("/api/feedback", { json: { answerId, rating: "up" }, bot: "w".repeat(40) });
  assert.equal((await callPublic(wrong(), () => feedbackRoute(wrong()))).status, 401);
  const browser = () => req("/api/feedback", { json: { answerId: bot.answerId, rating: "up" }, bot: BOT_TOKEN, origin: DOCS_ORIGIN });
  assert.equal((await callPublic(browser(), () => feedbackRoute(browser()))).status, 403);
  // 30 per 10 minutes per hashed address.
  run("DELETE FROM rate_limits");
  for (let i = 0; i < 30; i++) assert.equal((await rateDocs({ answerId, rating: "up" }, { ip: "198.51.100.99" })).status, 200);
  const limited = await rateDocs({ answerId, rating: "up" }, { ip: "198.51.100.99" });
  assert.equal(limited.status, 429);
  assert.equal((await body(limited)).error, "limit");
  assert.ok(limited.headers.get("retry-after"));
  // No address in the rate limits.
  assert.ok(!JSON.stringify(all("SELECT * FROM rate_limits")).includes("198.51.100.99"));
});

test("log on: the rating sits on the log entry, the comment scrubbed; turning logging off deletes it", async () => {
  settings({ logging: { enabled: true } });
  const { answerId } = await askDocs("How do I restore a backup?");
  assert.equal(all("SELECT 1 FROM rateable_answers").length, 0, "not in the short-lived table");
  const row = one<{ id: number; answer_id: string }>("SELECT id, answer_id FROM qa_log")!;
  assert.equal(row.answer_id, answerId);
  assert.equal(
    (await rateDocs({ answerId, rating: "down", reason: "incomplete", comment: "Mail me at anna@example.org or +49 170 1234567​" })).status,
    200,
  );
  const r = one<Record<string, any>>("SELECT * FROM log_ratings")!;
  assert.equal(r.log_id, row.id);
  assert.equal(r.rating, "down");
  assert.equal(r.reason, "incomplete");
  assert.equal(r.comment, "Mail me at [e-mail] or [number]");
  assert.deepEqual(counts(), [{ day: dayKey(T), source: "docs", locale: "en", rating: "down", reason: "incomplete", count: 1 }]);
  // Last one wins: 👍 clears reason and comment.
  assert.equal((await rateDocs({ answerId, rating: "up", comment: "ignored" })).status, 200);
  const r2 = one<Record<string, any>>("SELECT * FROM log_ratings")!;
  assert.equal(r2.rating, "up");
  assert.equal(r2.reason, null);
  assert.equal(r2.comment, null);
  assert.deepEqual(counts(), [{ day: dayKey(T), source: "docs", locale: "en", rating: "up", reason: "", count: 1 }]);
  await rateDocs({ answerId, rating: "down", comment: "still wrong" });
  // Logging off (through the admin API, as flowplan-admin does it): the log and the ratings' text go, the counts stay.
  const off = await adminGet("/api/admin/settings", "settings", { method: "PUT", json: { settings: { logging: { enabled: false } }, actor: "t" } });
  assert.equal(off.status, 200);
  assert.equal(all("SELECT 1 FROM qa_log").length, 0);
  assert.equal(all("SELECT 1 FROM log_ratings").length, 0);
  assert.deepEqual(counts(), [{ day: dayKey(T), source: "docs", locale: "en", rating: "down", reason: "", count: 1 }]);
  // The answer can't be rated any more (its entry is gone).
  assert.equal((await rateDocs({ answerId, rating: "up" })).status, 404);
});

test("retention deletes a rating with its log entry", async () => {
  settings({ logging: { enabled: true, retentionDays: 1 } });
  const { answerId } = await askDocs();
  await rateDocs({ answerId, rating: "down", comment: "bad" });
  at = T + 2 * DAY;
  maintenance(at);
  assert.equal(all("SELECT 1 FROM qa_log").length, 0);
  assert.equal(all("SELECT 1 FROM log_ratings").length, 0);
});

test("admin: stats, entries, handled marks, the prompt and the summary", async () => {
  // Log off: counts only.
  const off = await askDocs("Off question");
  await rateDocs({ answerId: off.answerId, rating: "down", reason: "wrong", comment: "dropped" });
  let s = await body(await adminGet("/api/admin/feedback?days=7", "feedback"));
  assert.equal(s.enabled, false);
  assert.deepEqual(s.totals, { up: 0, down: 1 });
  assert.deepEqual(s.entries, []);
  assert.deepEqual((await body(await adminGet("/api/admin/feedback/prompt", "feedback/prompt"))), { prompt: null, count: 0 });

  settings({ logging: { enabled: true } });
  at = T - 2 * DAY;
  const a = await askDocs("How do I restore a backup?", "de");
  await rateDocs({ answerId: a.answerId, rating: "down", reason: "outdated", comment: "The button moved." });
  at = T - HOUR;
  const b = await askBot("Kann ich Outlook synchronisieren?");
  await rateBot({ answerId: b.answerId, rating: "down" });
  const c = await askDocs("What is a whiteboard?");
  await rateDocs({ answerId: c.answerId, rating: "up" });
  at = T;

  s = await body(await adminGet("/api/admin/feedback?days=7", "feedback"));
  assert.equal(s.enabled, true);
  assert.equal(s.days, 7);
  assert.deepEqual(s.totals, { up: 1, down: 3 });
  assert.equal(s.byDay.length, 7);
  assert.equal(s.byDay[0].day, dayKey(T - 6 * DAY));
  assert.deepEqual(s.byDay[6], { day: dayKey(T), up: 1, down: 2 });
  assert.deepEqual(s.byDay[4], { day: dayKey(T - 2 * DAY), up: 0, down: 1 });
  assert.deepEqual(s.bySource, { docs: { up: 1, down: 2 }, discord: { up: 0, down: 1 } });
  assert.deepEqual(s.byLocale, { en: { up: 1, down: 1 }, de: { up: 0, down: 2 } });
  assert.deepEqual(s.byReason, { wrong: 1, incomplete: 0, outdated: 1, unclear: 0, off_topic: 0, none: 1 });
  assert.equal(s.entries.length, 2, "only 👎 entries of the log");
  assert.equal(s.entries[0].question, "Kann ich Outlook synchronisieren?", "newest first");
  const first = s.entries[1];
  assert.deepEqual(Object.keys(first).sort(), ["answer", "at", "comment", "handled", "id", "locale", "question", "rating", "reason", "source", "sources"]);
  assert.equal(first.reason, "outdated");
  assert.equal(first.comment, "The button moved.");
  assert.equal(first.source, "docs");
  assert.equal(first.handled, false);
  assert.ok(Array.isArray(first.sources));
  // Window: days=1 leaves out the one two days ago.
  assert.equal((await body(await adminGet("/api/admin/feedback?days=1", "feedback"))).entries.length, 1);
  for (const d of ["0", "91", "x"]) assert.equal((await adminGet(`/api/admin/feedback?days=${d}`, "feedback")).status, 400, d);
  assert.equal((await adminGet("/api/admin/feedback?handled=2", "feedback")).status, 400);

  // The prompt: unhandled 👎 entries, newest first.
  let p = await body(await adminGet("/api/admin/feedback/prompt?days=30", "feedback/prompt"));
  assert.equal(p.count, 2);
  assert.match(p.prompt, /^Here are 2 answers from Flo, Flowplan's docs assistant, that users rated as bad in the last 30 days\./);
  assert.match(p.prompt, /lib\/prompt\.ts/);
  assert.ok(p.prompt.indexOf("Outlook") < p.prompt.indexOf("restore a backup"));
  assert.match(p.prompt, /Reason: outdated\nComment: The button moved\./);
  assert.match(p.prompt, /Reason: none given\nComment: none/);

  // Handled marks.
  const mark = (json: unknown) => adminGet("/api/admin/feedback-handled", "feedback-handled", { method: "POST", json });
  assert.deepEqual(await body(await mark({ ids: [first.id], handled: true, actor: "yannic" })), { ok: true, count: 1 });
  assert.equal(one<{ handled_by: string }>("SELECT handled_by FROM log_ratings WHERE log_id=?", first.id)!.handled_by, "yannic");
  s = await body(await adminGet("/api/admin/feedback", "feedback"));
  assert.deepEqual(s.entries.map((e: any) => e.handled), [false, true], "unhandled first");
  assert.equal((await body(await adminGet("/api/admin/feedback?handled=1", "feedback"))).entries.length, 1);
  assert.equal((await body(await adminGet("/api/admin/feedback?handled=0", "feedback"))).entries[0].handled, false);
  p = await body(await adminGet("/api/admin/feedback/prompt", "feedback/prompt"));
  assert.equal(p.count, 1);
  assert.ok(!p.prompt.includes("restore a backup"));
  assert.equal((await mark({ ids: [], handled: true })).status, 400);
  assert.equal((await mark({ ids: ["1"], handled: true })).status, 400);
  assert.equal((await mark({ ids: [first.id] })).status, 400);
  // A 👍 entry can't be marked.
  const upId = one<{ log_id: number }>("SELECT log_id FROM log_ratings WHERE rating='up'")!.log_id;
  assert.deepEqual(await body(await mark({ ids: [upId], handled: true })), { ok: true, count: 0 });
  assert.deepEqual(await body(await mark({ ids: [first.id], handled: false })), { ok: true, count: 1 });
  assert.equal((await adminGet("/api/admin/feedback-handled", "feedback-handled")).status, 405);

  // The summary: today and the month.
  const sum = await body(await adminGet("/api/admin/summary", "summary"));
  assert.deepEqual(sum.today.feedback, { up: 1, down: 2 });
  assert.deepEqual(sum.month.feedback, { up: 1, down: 3 });
});

test("the prompt is bounded to about 60 KB", async () => {
  settings({ logging: { enabled: true } });
  claude.reply = () => ({ text: "word ".repeat(600) });
  for (let i = 0; i < 40; i++) {
    const { answerId } = await askDocs(`Question ${i} ${"lorem ".repeat(300)}`);
    await rateDocs({ answerId, rating: "down" }, { ip: `198.51.100.${i + 1}` });
  }
  const p = await body(await adminGet("/api/admin/feedback/prompt", "feedback/prompt"));
  assert.ok(p.count > 0 && p.count < 40, String(p.count));
  assert.ok(Buffer.byteLength(p.prompt, "utf8") < 62_000);
  assert.match(p.prompt, /older ones were left out/);
});

test("the insight summary gets the period's 👎 questions with their reason (never the comment)", async () => {
  settings({ logging: { enabled: true } });
  at = T - DAY + HOUR;
  const { answerId } = await askDocs("How do I restore a backup? jane@example.org");
  await rateDocs({ answerId, rating: "down", reason: "outdated", comment: "SECRET-COMMENT" });
  at = T;
  claude.reply = (b: any) =>
    b?.system?.[0]?.text === INSIGHTS_SYSTEM_PROMPT
      ? {
          text: JSON.stringify({ topics: [{ title: "Backups", count: 1 }], unanswered: [], ideas: [], stillOpen: [], badlyRated: [{ topic: "Restoring backups", count: 1, note: "The steps are outdated." }] }),
          usage: { input_tokens: 1000, output_tokens: 100 },
        }
      : { text: "unexpected" };
  const r = await adminGet("/api/admin/insights", "insights", { method: "POST", json: { actor: "t" } });
  assert.equal(r.status, 200);
  const sent = userText(claude.requests[claude.requests.length - 1].body);
  assert.match(sent, /<badly_rated>\n<b n="1" reason="outdated">How do I restore a backup\? \[e-mail\]<\/b>\n<\/badly_rated>/);
  assert.ok(!sent.includes("SECRET-COMMENT"));
  const schema = claude.requests[claude.requests.length - 1].body.output_config.format.schema;
  assert.ok("badlyRated" in schema.properties && !schema.required.includes("badlyRated"));
  const entry = (await body(r)).entry;
  assert.deepEqual(entry.result.badlyRated, [{ topic: "Restoring backups", count: 1, note: "The steps are outdated." }]);
  assert.match(entry.prompt, /Answers users rated as bad, by topic:\n- Restoring backups \(×1\) – The steps are outdated\./);
});

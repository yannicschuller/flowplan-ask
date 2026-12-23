// Entries of the Flowplan Marketplace that fit a question, as one more data
// block in the prompt (README "Marketplace entries"). The service fetches
// the public list (GET /api/templates, page by page) – never the model,
// which has no tools – and only when a question asks for something
// ready-made; the requests carry nothing about the question or the person.
// The list stays in memory for an hour; after that the old copy goes on
// being used while a new one is fetched, and while the marketplace can't be
// read. Without a list the question is answered without entries.
//
// Titles, summaries and names are written by strangers: cleaned, shortened
// and only ever data. Links are built here from the checked slug.
import { config } from "./config";
import { now } from "./clock";
import type { Locale } from "./docs";
import { indexEntries, pickEntries, wantsEntries, type Kind, type MarketplaceEntry, type MarketplaceIndex } from "./marketplace-match";

export const LIST_TTL = 60 * 60_000;
// After a failed fetch the next try waits this long.
export const LIST_RETRY_AFTER = 60_000;
// An old copy is better than none – for a day (entries may have been taken down).
export const LIST_STALE_AFTER = 24 * 60 * 60_000;
// For the whole list, all pages together.
export const LIST_TIMEOUT_MS = 4000;
const PAGE_SIZE = 100;
export const MAX_LIST_ENTRIES = 2000;
export const MAX_LIST_BYTES = 8 * 1024 * 1024;
// The block's upper bound (README; part of the reserved worst case).
export const MARKETPLACE_MAX_CHARS = 3600;
const TITLE_CHARS = 100;
const AUTHOR_CHARS = 50;
const SUMMARY_CHARS = 240;

// What an entry is, in the words of the marketplace (its lib/catalog.ts).
const KINDS: Record<Kind, string> = {
  document: "document template",
  database: "database template",
  workflow: "workflow",
  whiteboard: "whiteboard template",
  appearance: "appearance",
  "link-rules": "automatic links",
  theme: "theme",
  flowlet: "Flowlet",
};
// The marketplace's own rule for an address (its lib/admin-edit.ts SLUG).
export const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?$/;

// One short line: no control, invisible, private-use or unassigned
// characters, no angle or square brackets, quotes or backticks that could
// end the block, an attribute or a link, and no addresses.
export function entryText(v: unknown, max: number) {
  if (typeof v !== "string") return "";
  const clean = v
    .slice(0, 2000)
    .normalize("NFC")
    .replace(/[\p{Cf}\p{Co}\p{Cn}\p{Cs}]/gu, "")
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, " ")
    .replace(/[<[]/g, "‹")
    .replace(/[>\]]/g, "›")
    .replace(/["`]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
  const chars = Array.from(clean);
  return chars.length <= max ? clean : `${chars.slice(0, max - 1).join("").trimEnd()}…`;
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.trunc(v) : 0);

// One entry of the list; null when its address, kind or title is unusable.
export function parseEntry(json: unknown): MarketplaceEntry | null {
  const o = obj(json);
  if (typeof o.slug !== "string" || !SLUG.test(o.slug) || typeof o.kind !== "string" || !Object.hasOwn(KINDS, o.kind)) return null;
  const title = entryText(o.title, TITLE_CHARS);
  const de = entryText(obj(o.titles).de, TITLE_CHARS) || title;
  const en = entryText(obj(o.titles).en, TITLE_CHARS) || title;
  if (!de && !en) return null;
  return {
    slug: o.slug,
    kind: o.kind as Kind,
    titles: { de: de || en, en: en || de },
    summary: { de: entryText(obj(o.summary).de, SUMMARY_CHARS), en: entryText(obj(o.summary).en, SUMMARY_CHARS) },
    tags: (Array.isArray(o.tags) ? o.tags : [])
      .slice(0, 10)
      .map((t) => entryText(t, 32))
      .filter(Boolean),
    author: entryText(obj(o.author).name, AUTHOR_CHARS),
    official: o.official === true,
    featured: o.featured === true,
    minVersion: typeof o.minVersion === "string" && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(o.minVersion) ? o.minVersion : "",
    uses: count(o.downloads) + count(o.opens),
  };
}

// ---- Fetching ----

async function getPage(url: string, signal: AbortSignal, maxBytes: number) {
  const res = await fetch(url, {
    headers: { accept: "application/json", "user-agent": "flowplan-ask (marketplace)" },
    redirect: "follow",
    credentials: "omit",
    cache: "no-store",
    signal,
  });
  if (!res.ok || !res.body || (res.url && new URL(res.url).origin !== new URL(url).origin)) {
    await res.body?.cancel();
    throw new Error(res.ok ? "redirected to another origin" : `HTTP ${res.status}`);
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  // Leaving the loop early cancels the rest of the body.
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > maxBytes) throw new Error("too large");
    chunks.push(chunk);
  }
  return { json: obj(JSON.parse(Buffer.concat(chunks).toString("utf8"))), size };
}

// The whole list or an error – never half of it.
async function fetchList(base: string): Promise<MarketplaceEntry[]> {
  const signal = AbortSignal.timeout(LIST_TIMEOUT_MS);
  const entries = new Map<string, MarketplaceEntry>();
  let bytes = 0;
  for (let offset = 0; offset < MAX_LIST_ENTRIES; offset += PAGE_SIZE) {
    const { json, size } = await getPage(`${base}/api/templates?sort=newest&limit=${PAGE_SIZE}&offset=${offset}`, signal, MAX_LIST_BYTES - bytes);
    bytes += size;
    if (!Array.isArray(json.templates)) throw new Error("not a list");
    // An entry published meanwhile moves the pages by one: the same slug twice counts once.
    for (const t of json.templates.slice(0, PAGE_SIZE)) {
      const entry = parseEntry(t);
      if (entry) entries.set(entry.slug, entry);
    }
    if (json.templates.length < PAGE_SIZE || offset + PAGE_SIZE >= count(json.total)) break;
  }
  return [...entries.values()];
}

type Loaded = { index: MarketplaceIndex; slugs: Set<string> };
type Cache = { base: string; value: Loaded | null; at: number; failedAt: number; pending: Promise<void> | null };
const holder = globalThis as unknown as { askMarketplace?: Cache };
export const forgetMarketplace = () => {
  holder.askMarketplace = undefined;
};

const usable = (c: Cache) => (c.value && now() - c.at < LIST_STALE_AFTER ? c.value : null);

async function load(base: string): Promise<Loaded | null> {
  if (holder.askMarketplace?.base !== base) holder.askMarketplace = { base, value: null, at: 0, failedAt: 0, pending: null };
  const c = holder.askMarketplace;
  if (c.value && now() - c.at < LIST_TTL) return c.value;
  if (!c.failedAt || now() - c.failedAt >= LIST_RETRY_AFTER) {
    // One fetch at a time.
    c.pending ??= fetchList(base)
      .then((entries) => {
        c.value = { index: indexEntries(entries), slugs: new Set(entries.map((e) => e.slug)) };
        c.at = now();
        c.failedAt = 0;
      })
      .catch((error: unknown) => {
        c.failedAt = now();
        // The address is the maintainer's setting – never anything personal.
        console.error(`marketplace: the list could not be read (${error instanceof Error ? (error.name === "TimeoutError" ? "timeout" : error.message.slice(0, 80)) : "error"})`);
      })
      .finally(() => {
        c.pending = null;
      });
    // Only a question without any copy waits.
    if (!usable(c)) await c.pending;
  }
  return usable(c);
}

// The entries for a question and the previous one (none when nothing fits,
// when switched off, or when there is no list).
export async function marketplaceEntries(question: string, previous = ""): Promise<MarketplaceEntry[]> {
  const base = config.marketplaceUrl();
  if (!base || !wantsEntries(question, previous)) return [];
  const loaded = await load(base);
  return loaded ? pickEntries(loaded.index, question, previous) : [];
}

// Whether an answer may link to this entry's page: only to one the list
// has – an address the model made up (or took from the conversation) goes.
export function knownEntry(slug: string) {
  const c = holder.askMarketplace;
  return !!c && c.base === config.marketplaceUrl() && !!usable(c)?.slugs.has(slug);
}

// The data block (lib/prompt.ts puts it into the user turn); undefined without entries.
export function marketplaceBlock(entries: MarketplaceEntry[], locale: Locale): string | undefined {
  const base = config.marketplaceUrl();
  if (!base || !entries.length) return undefined;
  const other: Locale = locale === "de" ? "en" : "de";
  const open = `<marketplace_entries page="${base}">`;
  const close = "</marketplace_entries>";
  const blocks: string[] = [];
  let size = open.length + close.length + 2;
  for (const e of entries) {
    const attrs = [
      `kind="${KINDS[e.kind]}"`,
      `title="${e.titles[locale]}"`,
      `url="${base}/t/${e.slug}"`,
      `official="${e.official ? "yes" : "no"}"`,
      ...(e.official ? [] : [`author="${e.author || "unknown"}"`]),
      ...(e.minVersion ? [`needs_flowplan="${e.minVersion}"`] : []),
    ];
    const block = `<entry ${attrs.join(" ")}>\n${e.summary[locale] || e.summary[other]}\n</entry>`;
    if (size + block.length + 1 > MARKETPLACE_MAX_CHARS) break;
    size += block.length + 1;
    blocks.push(block);
  }
  return blocks.length ? [open, ...blocks, close].join("\n") : undefined;
}

// A local stand-in for the marketplace's public list (GET /api/templates),
// with the shapes, the filters used here, the paging (limit 1–100, default
// 24) and the order (newest first) of flowplan-marketplace's
// lib/routes.ts listTemplatesRoute and lib/store.ts templateSummary – never
// the network. The entries are the official ones of its seed/official/
// (tests/fixtures/marketplace-official.json) and a few made-up community
// ones. `state` can be replaced; records every request's path, query and headers.
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { readFileSync } from "node:fs";

type Row = {
  slug: string;
  kind: string;
  title: string;
  titles?: { de: string; en: string };
  summary: { de: string; en: string };
  tags: string[];
  category?: string;
  minVersion?: string;
  downloads?: number;
  opens?: number;
  featured?: boolean;
  official?: boolean;
  author?: { name: string; handle: string };
};

const OFFICIAL = JSON.parse(readFileSync(new URL("./fixtures/marketplace-official.json", import.meta.url), "utf8")) as Row[];

export const COMMUNITY: Row[] = [
  { slug: "urlaubsplaner-team", kind: "database", title: "Urlaubsplaner fürs Team", titles: { de: "Urlaubsplaner fürs Team", en: "Team vacation planner" }, summary: { de: "Urlaubsanträge, Vertretung und Resturlaub in einem Kalender.", en: "Vacation requests, cover and days left in one calendar." }, tags: ["Urlaub", "Team", "HR"], author: { name: "Mara", handle: "mara" }, downloads: 40 },
  { slug: "nordlicht", kind: "theme", title: "Nordlicht", titles: { de: "Nordlicht", en: "Northern lights" }, summary: { de: "Dunkles Theme mit Grün- und Violetttönen.", en: "A dark theme with green and purple tones." }, tags: ["Dunkel", "Grün"], minVersion: "0.16.0", author: { name: "Jo", handle: "jo" }, downloads: 25 },
  { slug: "papier", kind: "theme", title: "Papier", titles: { de: "Papier", en: "Paper" }, summary: { de: "Helles, warmes Theme mit Serifenschrift.", en: "A light, warm theme with a serif typeface." }, tags: ["Hell", "Warm"], minVersion: "0.16.0", author: { name: "Jo", handle: "jo" }, downloads: 12 },
  { slug: "pomodoro-timer", kind: "flowlet", title: "Pomodoro Timer", titles: { de: "Pomodoro-Timer", en: "Pomodoro timer" }, summary: { de: "Ein Timer für konzentriertes Arbeiten direkt im Dokument.", en: "A timer for focused work inside a document." }, tags: ["Timer", "Fokus"], minVersion: "0.16.0", author: { name: "Ben", handle: "ben" }, downloads: 60 },
  { slug: "wetter", kind: "flowlet", title: "Wetter", titles: { de: "Wetter", en: "Weather" }, summary: { de: "Das Wetter der nächsten Tage auf der Startseite.", en: "The weather of the next days on the home page." }, tags: ["Wetter"], minVersion: "0.16.0", author: { name: "Ben", handle: "ben" }, downloads: 30 },
  { slug: "spanisch-a1", kind: "database", title: "Spanisch A1", titles: { de: "Spanisch A1", en: "Spanish A1" }, summary: { de: "500 Karteikarten für den Einstieg, mit Beispielsätzen.", en: "500 flashcards for beginners, with example sentences." }, tags: ["Lernkarten", "Spanisch", "Sprache"], author: { name: "Lucía", handle: "lucia" }, downloads: 80 },
  { slug: "anatomie-knochen", kind: "database", title: "Anatomie: Knochen", titles: { de: "Anatomie: Knochen", en: "Anatomy: bones" }, summary: { de: "Lernkarten mit Bildern zu den Knochen des Menschen.", en: "Flashcards with pictures of the human bones." }, tags: ["Lernkarten", "Medizin"], author: { name: "Tim", handle: "tim" }, downloads: 15 },
];

const DAY = 86_400_000;
const START = Date.UTC(2026, 5, 1);
export const listEntry = (base: string, row: Row, i: number) => {
  const titles = { de: row.titles?.de || row.title, en: row.titles?.en || row.title };
  const author = row.author ?? { name: "Flowplan", handle: "flowplan" };
  const preview = `${base}/api/templates/${row.slug}/previews/1?version=1&r=0123456789ab`;
  return {
    id: `id-${row.slug}`,
    slug: row.slug,
    url: `${base}/t/${row.slug}`,
    kind: row.kind,
    title: row.title,
    titles,
    summary: row.summary,
    category: row.category ?? "other",
    tags: row.tags,
    language: "de",
    minVersion: row.minVersion ?? "0.9.4",
    license: "CC-BY-4.0",
    version: 1,
    author: { ...author, url: `${base}/u/${author.handle}` },
    publishedAt: new Date(START + i * DAY).toISOString(),
    updatedAt: new Date(START + i * DAY).toISOString(),
    downloads: row.downloads ?? 0,
    opens: row.opens ?? 0,
    featured: !!row.featured,
    official: row.official ?? !row.author,
    previewUrl: preview,
    previews: [preview],
    downloadUrl: `${base}/api/templates/${row.slug}/download`,
  };
};
export type ListEntry = ReturnType<typeof listEntry>;

export async function startMarketplaceMock() {
  const requests: { path: string; query: string; headers: IncomingHttpHeaders }[] = [];
  let base = "";
  const all = () => [...OFFICIAL, ...COMMUNITY].map((row, i) => listEntry(base, row, i)).reverse();
  const state = { entries: [] as unknown[], fail: false, delayMs: 0, raw: null as string | null, redirect: null as string | null };
  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://x");
    requests.push({ path: url.pathname, query: url.search, headers: req.headers });
    if (state.delayMs) await new Promise((resolve) => setTimeout(resolve, state.delayMs));
    // Only from the first address, so the target itself answers.
    if (state.redirect && req.headers.host?.startsWith("127.0.0.1")) {
      res.writeHead(302, { location: state.redirect });
      return void res.end();
    }
    if (state.fail || url.pathname !== "/api/templates") {
      res.writeHead(state.fail ? 500 : 404, { "content-type": "application/json" });
      return void res.end('{"error":"x"}');
    }
    const limit = Math.min(Math.max(Math.trunc(Number(url.searchParams.get("limit") || 24)), 1), 100);
    const offset = Math.max(Math.trunc(Number(url.searchParams.get("offset") || 0)), 0);
    res.writeHead(200, { "content-type": "application/json", "cache-control": "public, max-age=60", "access-control-allow-origin": "*" });
    res.end(state.raw ?? JSON.stringify({ templates: state.entries.slice(offset, offset + limit), total: state.entries.length }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  state.entries = all();
  return {
    base,
    requests,
    state,
    all,
    reset() {
      requests.length = 0;
      Object.assign(state, { entries: all(), fail: false, delayMs: 0, raw: null, redirect: null });
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

// The vendored feature catalogue (vendor/feature-catalog.json, from the
// Flowplan server's feature-catalog.json via `npm run feature-catalog`):
// well-formed, only the subset this service needs, and the copy is
// idempotent (vendoring the vendored file gives the same file).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CATALOG, CATALOG_FORMAT, SWITCHABLE, catalogProblems, subsetCatalog } from "../lib/feature-catalog";

const file = readFileSync(new URL("../vendor/feature-catalog.json", import.meta.url), "utf8");

test("the vendored catalogue is well-formed and only the subset", () => {
  assert.deepEqual(catalogProblems(CATALOG), []);
  assert.equal(CATALOG.format, CATALOG_FORMAT);
  assert.ok(Number.isInteger(CATALOG.version) && CATALOG.version >= 1);
  assert.ok(CATALOG.locales.includes("en") && CATALOG.locales.includes("de"));
  // Locales with a script (zh-Hant) are catalogue locales too.
  assert.ok(CATALOG.locales.includes("zh-Hant"));
  assert.deepEqual(Object.keys(CATALOG).sort(), ["blocks", "format", "groups", "locales", "questions", "since", "version"]);
  for (const b of CATALOG.blocks) assert.deepEqual(Object.keys(b).sort(), ["description", "fixed", "group", "id", "label", "requires"]);
  // Keys and file names only: the texts may say "media server" (calls).
  assert.ok(!/"(media|setupLink|settingRules)"\s*:|\.webm|\.webp/.test(file), "no media, rules or setup-link format");
  // Formatted as the script writes it.
  assert.equal(file, `${JSON.stringify(subsetCatalog(JSON.parse(file)), null, 2)}\n`);
  // Something to switch, and the always-on ones are not part of it.
  assert.ok(SWITCHABLE.length >= 5);
  assert.ok(SWITCHABLE.every((b) => !b.fixed));
  assert.ok(CATALOG.blocks.some((b) => b.fixed && b.id === "documents"));
  // Every dependency is a block; every question has answers.
  const ids = new Set(CATALOG.blocks.map((b) => b.id));
  for (const b of CATALOG.blocks) for (const r of b.requires) assert.ok(ids.has(r), `${b.id} requires ${r}`);
  for (const q of CATALOG.questions) assert.ok(q.answers.length > 0, q.id);
});

test("vendoring: a server catalogue is cut to the subset; a broken one is refused", () => {
  const source = {
    format: CATALOG_FORMAT,
    version: 3,
    since: "1.2.3",
    locales: ["de", "en"],
    levels: ["instance"],
    groups: [{ id: "writing", title: { de: "Schreiben", en: "Writing" }, description: { en: "Pages." } }],
    blocks: [
      { id: "documents", group: "writing", fixed: true, icon: "FileText", requires: [], label: { de: "Dokumente", en: "Documents" }, description: { en: "Always there." }, media: { still: "/x.webp" } },
      { id: "pdf", group: "writing", fixed: false, icon: "File", requires: ["documents"], label: { en: "PDF" }, description: { en: "Annotate PDFs." }, content: "pdfs" },
    ],
    questions: [{ id: "writing", audience: "everyone", multiple: true, label: { en: "How do you write?" }, answers: [{ id: "pdfs", label: { en: "PDFs" }, extra: 1 }] }],
    rules: [{ question: "writing", answer: "pdfs", on: ["pdf"] }],
    setupLink: { format: "flowplan-setup-link" },
  };
  const subset = subsetCatalog(source);
  assert.deepEqual(subset, {
    format: CATALOG_FORMAT,
    version: 3,
    since: "1.2.3",
    locales: ["de", "en"],
    groups: [{ id: "writing", title: { de: "Schreiben", en: "Writing" } }],
    blocks: [
      { id: "documents", group: "writing", fixed: true, requires: [], label: { de: "Dokumente", en: "Documents" }, description: { en: "Always there." } },
      { id: "pdf", group: "writing", fixed: false, requires: ["documents"], label: { en: "PDF" }, description: { en: "Annotate PDFs." } },
    ],
    questions: [{ id: "writing", audience: "everyone", multiple: true, label: { en: "How do you write?" }, answers: [{ id: "pdfs", label: { en: "PDFs" } }] }],
  });
  assert.deepEqual(catalogProblems(subset), []);
  const broken = (patch: (s: any) => void) => {
    const s = JSON.parse(JSON.stringify(source));
    patch(s);
    return s;
  };
  for (const [name, bad] of [
    ["format", broken((s) => (s.format = "other"))],
    ["version", broken((s) => (s.version = "1"))],
    ["unknown group", broken((s) => (s.blocks[1].group = "nope"))],
    ["unknown dependency", broken((s) => (s.blocks[1].requires = ["ghost"]))],
    ["duplicate id", broken((s) => (s.blocks[1].id = "documents"))],
    ["bad id", broken((s) => (s.blocks[1].id = "PDF <x>"))],
    ["no English label", broken((s) => (s.blocks[1].label = { de: "PDF" }))],
    ["markup in a description", broken((s) => (s.blocks[1].description.en = "<script>x</script>"))],
    ["a line break", broken((s) => (s.blocks[1].description.en = "two\nlines"))],
    ["text in an unknown locale", broken((s) => (s.blocks[1].label.xx = "x"))],
    ["a locale that is no language code", broken((s) => s.locales.push("zh_hant"))],
    ["nothing switchable", broken((s) => (s.blocks[1].fixed = true))],
    ["answers", broken((s) => (s.questions[0].answers = []))],
  ] as const) {
    assert.ok(catalogProblems(bad).length > 0, name);
    assert.throws(() => subsetCatalog(bad), /Invalid feature catalogue/, name);
  }
});

// The format of Flowplan's feature catalogue (flowplan#835) and the subset
// this service vendors from it (lib/feature-catalog.ts): checks and the
// subset, without the vendored file itself, so scripts/feature-catalog.ts
// can use it before that file exists.
export const CATALOG_FORMAT = "flowplan-feature-catalog";
export type Text = Record<string, string>;
export type CatalogBlock = { id: string; group: string; fixed: boolean; requires: string[]; label: Text; description: Text };
export type CatalogQuestion = { id: string; audience: string; multiple: boolean; label: Text; answers: { id: string; label: Text }[] };
export type FeatureCatalog = {
  format: typeof CATALOG_FORMAT;
  version: number;
  since: string;
  locales: string[];
  groups: { id: string; title: Text }[];
  blocks: CatalogBlock[];
  questions: CatalogQuestion[];
};

const ID = /^[a-z][a-z0-9-]{0,39}$/;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
// Plain one-line text: no control characters, no angle brackets (it goes
// into a prompt as data), bounded.
const plain = (v: unknown, max: number) => typeof v === "string" && v.trim().length > 0 && v.length <= max && !/[\u0000-\u001f\u007f<>]/.test(v);

// Every problem of a catalogue (the vendored subset, or the server's whole
// file – it is a superset), [] when it is well-formed.
export function catalogProblems(v: unknown): string[] {
  const errors: string[] = [];
  if (!isObj(v)) return ["catalogue: object"];
  if (v.format !== CATALOG_FORMAT) errors.push(`format: ${CATALOG_FORMAT}`);
  if (!Number.isInteger(v.version) || (v.version as number) < 1) errors.push("version: integer ≥ 1");
  if (typeof v.since !== "string" || !/^\d+\.\d+\.\d+$/.test(v.since)) errors.push("since: a version x.y.z");
  const locales = Array.isArray(v.locales) ? v.locales : [];
  if (!locales.length || !locales.every((l) => typeof l === "string" && /^[a-z]{2}(-[A-Z][a-z]{3})?$/.test(l)) || !locales.includes("en"))
    errors.push("locales: two-letter codes (with a script, e.g. zh-Hant), en among them");
  const text = (t: unknown, where: string, max: number) => {
    if (!isObj(t) || !plain(t.en, max)) errors.push(`${where}: an English text (≤ ${max} characters, one line)`);
    else for (const [k, s] of Object.entries(t)) if (!locales.includes(k) || !plain(s, max)) errors.push(`${where}.${k}: a text in a catalogue locale`);
  };
  const groups = Array.isArray(v.groups) ? v.groups : [];
  if (!groups.length) errors.push("groups: a non-empty list");
  const groupIds = new Set<string>();
  for (const [i, g] of groups.entries()) {
    if (!isObj(g) || typeof g.id !== "string" || !ID.test(g.id) || groupIds.has(g.id)) errors.push(`groups[${i}].id: a unique id`);
    else groupIds.add(g.id);
    text(isObj(g) ? g.title : undefined, `groups[${i}].title`, 60);
  }
  const blocks = Array.isArray(v.blocks) ? v.blocks : [];
  if (!blocks.length || blocks.length > 100) errors.push("blocks: 1–100 blocks");
  const blockIds = new Set(blocks.map((b) => (isObj(b) ? b.id : undefined)));
  const seen = new Set<string>();
  for (const [i, b] of blocks.entries()) {
    if (!isObj(b)) {
      errors.push(`blocks[${i}]: object`);
      continue;
    }
    if (typeof b.id !== "string" || !ID.test(b.id) || seen.has(b.id)) errors.push(`blocks[${i}].id: a unique id`);
    else seen.add(b.id);
    if (typeof b.group !== "string" || !groupIds.has(b.group)) errors.push(`blocks[${i}].group: a group id`);
    if (typeof b.fixed !== "boolean") errors.push(`blocks[${i}].fixed: boolean`);
    if (!Array.isArray(b.requires) || !b.requires.every((r) => typeof r === "string" && r !== b.id && blockIds.has(r)))
      errors.push(`blocks[${i}].requires: ids of other blocks`);
    text(b.label, `blocks[${i}].label`, 80);
    text(b.description, `blocks[${i}].description`, 300);
  }
  if (!blocks.some((b) => isObj(b) && b.fixed === false)) errors.push("blocks: at least one switchable block");
  const questions = Array.isArray(v.questions) ? v.questions : [];
  const qIds = new Set<string>();
  for (const [i, q] of questions.entries()) {
    if (!isObj(q) || typeof q.id !== "string" || !ID.test(q.id) || qIds.has(q.id)) {
      errors.push(`questions[${i}].id: a unique id`);
      continue;
    }
    qIds.add(q.id);
    if (typeof q.audience !== "string" || !ID.test(q.audience)) errors.push(`questions[${i}].audience: an id`);
    if (typeof q.multiple !== "boolean") errors.push(`questions[${i}].multiple: boolean`);
    text(q.label, `questions[${i}].label`, 200);
    const answers = Array.isArray(q.answers) ? q.answers : [];
    if (!answers.length || answers.length > 30) errors.push(`questions[${i}].answers: 1–30 answers`);
    const aIds = new Set<string>();
    for (const [j, a] of answers.entries()) {
      if (!isObj(a) || typeof a.id !== "string" || !ID.test(a.id) || aIds.has(a.id)) errors.push(`questions[${i}].answers[${j}].id: a unique id`);
      else aIds.add(a.id);
      text(isObj(a) ? a.label : undefined, `questions[${i}].answers[${j}].label`, 200);
    }
  }
  return errors;
}

const pick = (t: Record<string, unknown>, locales: string[]): Text => Object.fromEntries(locales.filter((l) => typeof t[l] === "string").map((l) => [l, t[l] as string]));

// The subset this service keeps of the server's catalogue (no media, rules,
// reasons or setup-link format – the website has its own copy for those).
export function subsetCatalog(source: unknown): FeatureCatalog {
  const problems = catalogProblems(source);
  if (problems.length) throw new Error(`Invalid feature catalogue:\n- ${problems.slice(0, 20).join("\n- ")}`);
  const s = source as Record<string, any>;
  const locales = s.locales as string[];
  return {
    format: CATALOG_FORMAT,
    version: s.version,
    since: s.since,
    locales,
    groups: s.groups.map((g: any) => ({ id: g.id, title: pick(g.title, locales) })),
    blocks: s.blocks.map((b: any) => ({
      id: b.id,
      group: b.group,
      fixed: b.fixed,
      requires: [...b.requires],
      label: pick(b.label, locales),
      description: pick(b.description, locales),
    })),
    questions: (s.questions ?? []).map((q: any) => ({
      id: q.id,
      audience: q.audience,
      multiple: q.multiple,
      label: pick(q.label, locales),
      answers: q.answers.map((a: any) => ({ id: a.id, label: pick(a.label, locales) })),
    })),
  };
}


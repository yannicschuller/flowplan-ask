// Which marketplace entries fit a question (README "Marketplace entries"):
// plain rules over words, German and English, no model call – the same
// question over the same list always gives the same entries.
//
// First the question has to ask for something ready-made (a template, a
// theme, a Flowlet, a deck …, `intentOf`); an ordinary how-to question gets
// nothing. Then its topic words – without the words every such question has –
// are compared with title, tags and summary of the entries.
import { fold, stem, words } from "./text";

export type Kind = "document" | "database" | "workflow" | "whiteboard" | "appearance" | "link-rules" | "theme" | "flowlet";
export type MarketplaceEntry = {
  slug: string;
  kind: Kind;
  // The title and summary per language ("" where there is none).
  titles: { de: string; en: string };
  summary: { de: string; en: string };
  tags: string[];
  author: string;
  official: boolean;
  featured: boolean;
  minVersion: string;
  // Downloads and openings – only for the order of equally good entries.
  uses: number;
};

export const MAX_ENTRIES_PER_QUESTION = 5;
// Topic words compared at most (a very long question).
const MAX_TOPICS = 20;

// ---- Words ----

// The stemmer until nothing changes, doubled last letter off: "Meetings",
// "Meeting" → "meet", "planner", "planning", "Planung" → "plan".
export function norm(word: string) {
  let w = word;
  for (let i = 0; i < 4; i++) {
    const next = stem(w);
    if (next === w) break;
    w = next;
  }
  return w.length > 4 ? w.replace(/([bdglmnprt])\1$/, "$1") : w;
}
const normSet = (text: string) => new Set(words(text).map(norm));

// Second halves of German compounds: "Urlaubsplanung" is "urlaub" + "plan".
const HEADS = (
  "planung planer planner plan plane liste listen protokoll protokolle vorlage vorlagen template verwaltung tracker kalender notiz notizen karten " +
  "sammlung ubersicht bericht berichte checkliste tagebuch board datenbank agenda matrix analyse register dokument seite diagramm log workflow theme"
)
  .split(" ")
  .sort((a, b) => b.length - a.length);
function parts(word: string): string[] {
  const whole = norm(word);
  if (GENERIC.has(whole)) return [whole];
  for (const head of HEADS) {
    if (!word.endsWith(head) || word.length - head.length < 4) continue;
    const front = word.slice(0, -head.length);
    // The joining "s" or "n" ("Urlaub-s-planung", "Reihe-n-…"); the stemmer takes the "n".
    return [norm(front.length > 4 ? front.replace(/s$/, "") : front), norm(head)];
  }
  return [whole];
}
const tokens = (text: string) => [...new Set(words(text).flatMap(parts))];

// Words any question of this kind has, or that name a part of Flowplan
// rather than a topic: never a topic of their own.
const GENERIC = normSet(
  "vorlage vorlagen template templates marketplace marktplatz theme themes flowlet flowlets erscheinungsbild erscheinungsbilder appearance appearances farbschema " +
    "design designs workflow workflows whiteboard whiteboards datenbank datenbanken database databases dokument dokumente document documents doc seite seiten page pages " +
    "tabelle table karteikarte karteikarten lernkarte lernkarten flashcard flashcards karte karten card cards deck decks stapel automation automations automatisierung " +
    "eintrag eintrage entry entries item items community offiziell offizielle official fertig fertige fertiges fertigen ready made readymade prebuilt vorgefertigt " +
    "suche suchen looking search searching finde finden find gefunden brauche brauchen need needs mochte want wants wunsche empfehlen empfiehlst empfehlung recommend " +
    "recommendation suggest vorschlag vorschlagen zeig zeige zeigen show give gib sag tell nenne kennst know beispiel beispiele example examples existiert exist exists " +
    "verfugbar available anbieten offer bietet download downloads herunterladen beste besten best gute guter gutes good great nice cool schon schone schones schoner simple einfach " +
    "einfache einfaches free kostenlos kostenlose neu neue neues new eigene eigenes own passend passende passendes suitable using use uses used nutze nutzen verwenden verwende " +
    "create creating erstellen erstelle anlegen lege bauen baue build make machen way moglichkeit option ding dinge thing things something irgendwas jemand someone " +
    "deutsch deutsche englisch englische german english sprache app web link links url help hilfe helfen helft help helps bereits already schonmal vielleicht maybe really " +
    "eventuell zufallig actually lot kind sort art type typ auswahl choose wahlen welch gern gerne like lieber one ones start starting anfangen setup set get getting " +
    "track tracking tracken fuhren verwalten verwalte manage managing organize organise organisieren organisiere keep keeping halten behalten planen plane erfassen install installiere installieren import importiere importieren ubernehmen ubernehme anwenden apply open offnen " +
    "hast habt hatte kannst konnt let turn turns run runs send sends schickt schicken automatisch automatische automatically",
);
// Words that say little alone: they add to a match and only decide when the
// question has nothing better.
const WEAK = normSet(
  "plan planung planer planner planning liste list tracker board kalender calendar notiz note notes protokoll management verwaltung team teams arbeit work software " +
    "ubersicht overview checkliste checklist sammlung collection buch log register matrix analyse analysis privat private personal personlich personliche person persons people " +
    "leute company firma unternehmen group gruppe small kleine klein big gross grosse thema themen topic topics taglich daily tag day status datum date zeit time",
);
// Titles that are everyday words or a part of Flowplan's own material: only
// for questions that ask for a template in so many words.
const PLAIN = normSet("faq anleitung anleitungen guide guides howto release releases changelog status forum support docs dokumentation documentation glossar editorial workshop diagramm diagramme diagram diagrams");

// Words with one meaning, across both languages.
const MEANINGS = [
  "urlaub urlaube vacation vacations holiday holidays ferien reise reisen trip trips travel traveling",
  "urlaub vacation holiday ferien abwesenheit abwesenheiten absence absences leave",
  "besprechung besprechungen meeting meetings sitzung sitzungen treffen",
  "protokoll minutes notiz notizen note notes",
  "aufgabe aufgaben task tasks todo todos",
  "budget budgets haushalt haushaltsbuch haushaltsgeld household finanzen finance finances geld money ausgabe ausgaben expense expenses",
  "rezept rezepte kochbuch cookbook recipe recipes kochen cooking essen meal meals",
  "gewohnheit gewohnheiten habit habits routine routinen",
  "buch bucher book books lesen reading",
  "projekt projekte project projects",
  "ziel ziele goal goals objective objectives",
  "okr okrs",
  "woche wochentlich week weekly wochen",
  "monat monatlich month monthly",
  "jahr jahrlich year yearly annual",
  "quartal quarter quarterly",
  "bug bugs fehler",
  "bewerbung bewerbungen application applications hiring recruiting recruitment einstellung",
  "job jobs karriere career bewerbung jobsuche stelle",
  "bewerbungsgesprach vorstellungsgesprach interview interviews",
  "kunde kunden client clients customer customers",
  "kontakt kontakte contact contacts crm",
  "mail mails email emails",
  "fallig fallige falligkeit due overdue uberfallig uberfallige",
  "lieferant lieferanten vendor vendors supplier suppliers dienstleister",
  "entscheidung entscheidungen decision decisions",
  "retro retros retrospektive retrospektiven retrospective retrospectives",
  "ruckblick review reviews reflexion reflection",
  "vokabel vokabeln vokabular vocabulary vocab wortschatz",
  "veranstaltung veranstaltungen event events",
  "inventar inventory bestand lager stock",
  "abo abos subscription subscriptions",
  "vertrag vertrage contract contracts",
  "risiko risiken risk risks",
  "einarbeitung onboarding",
  "diagramm diagramme diagram diagrams chart",
  "flussdiagramm flowchart ablaufdiagramm",
  "organigramm orgchart",
  "mindmap mindmaps gedankenkarte",
  "dunkel dunkles dunkler dunkle dark nacht night",
  "hell helles heller light bright",
  "grun grunes green",
  "blau blaues blue",
  "rot rotes red",
  "violett lila purple violet",
  "ruhig ruhiges calm",
  "schrift schriftart font fonts",
  "gesetz gesetze law laws paragraf paragrafen paragraph legal recht",
  "ticket tickets",
  "zeitplan timeline zeitachse",
  "erinnerung erinnerungen erinnert erinnern reminder reminders remind reminds",
  "bericht berichte report reports",
  "tagebuch journal diary",
  "verein vereine club clubs association",
  "hochzeit wedding",
  "geburtstag birthday",
  "umzug moving",
  "sport fitness training workout workouts",
  "schule school unterricht lesson lessons lehrer teacher teachers",
  "einkauf shopping einkaufsliste groceries grocery",
  "umfrage survey poll",
  "rechnung rechnungen invoice invoices",
  "wetter weather",
  "countdown timer pomodoro",
  "spanisch spanish",
  "franzosisch french",
  "italienisch italian",
  "medizin medicine medical anatomie anatomy",
  "geschaft business unternehmen",
  "storung storungen incident incidents outage postmortem",
];
const meanings = new Map<string, Set<string>>();
for (const line of MEANINGS) {
  const group = [...normSet(line)];
  for (const w of group) {
    const set = meanings.get(w) ?? new Set<string>();
    for (const other of group) set.add(other);
    meanings.set(w, set);
  }
}

// How well a topic word fits a word of an entry: 1 the same, 0.9 the same
// meaning, 0.7 one is the first or last part of the other ("Rezept" in
// "Rezeptsammlung"; at least 5 letters, at least 3 more), else 0.
function fits(topic: string, word: string) {
  if (topic === word) return 1;
  if (meanings.get(topic)?.has(word)) return 0.9;
  const [short, long] = topic.length < word.length ? [topic, word] : [word, topic];
  if (short.length >= 5 && long.length - short.length >= 3 && (long.startsWith(short) || long.endsWith(short))) return 0.7;
  return 0;
}

// ---- What the question asks for ----

const W = "(?<![\\p{L}\\p{N}])";
const E = "(?![\\p{L}\\p{N}])";
const re = (source: string) => new RegExp(W + "(?:" + source + ")" + E, "u");

const TEMPLATE = "\\p{L}*vorlagen?|templates?";
const LOOK = "themes?|erscheinungsbild(?:er|ern|es)?|farbschema(?:ta|s)?|farbpaletten?|appearances?|colou?r schemes?|skins?";
const CARDS = "\\p{L}*karteikarten?|\\p{L}*lernkarten?|\\p{L}*vokabelkarten|flash ?cards?|(?:karten|lern)stapel|decks?";
const LINK_RULES = "link ?regeln?|link-regeln?|automatische\\w* links?|automatic links?|link rules?";
const THING = `${TEMPLATE}|${LOOK}|${CARDS}|${LINK_RULES}|\\p{L}*flowlets?|\\p{L}*workflows?|\\p{L}*whiteboards?`;

const HAS = {
  marketplace: re("market ?place|marktplatz"),
  template: re(TEMPLATE),
  look: re(LOOK),
  cards: re(CARDS),
  linkRules: re(LINK_RULES),
  flowlet: re("\\p{L}*flowlets?"),
  workflow: re("\\p{L}*workflows?|automations?|automatisierung(?:en)?"),
  whiteboard: re("\\p{L}*whiteboards?"),
  database: re("\\p{L}*datenbank(?:en)?|\\p{L}*databases?"),
  document: re("dokument(?:e|en)?|documents?"),
};
const READY = re("fertige?[nrs]?|vorgefertigte?[nrs]?|ready[- ]?made|pre-?built|off the shelf");
const OFFICIAL = re("offiziell\\w*|official");
// Asking whether something exists, or for a suggestion.
const EXISTS =
  "gibt ?(?:es|s)|gibts|is there|are there|there (?:is|are)|do you (?:have|know)|does (?:anyone|someone) have|have you got|habt ihr|hast du|hat jemand|kennst du|kennt ihr|" +
  "ich suche|suche(?: ich)?|wir suchen|(?:i am |i'm |we are |we're )?looking for|searching for|(?:ich|wir) brauchen?|(?:i|we) need|(?:ich|wir) hatten? gern\\w*|i(?:'d| would) like";
const ASKS =
  `${EXISTS}|` +
  "empfiehl\\w*|empfehl\\w*|recommend\\w*|suggest\\w*|schlag\\w*|zeig(?:e|st)?|show me|find|finden?|bekomme|which|what|welche[nrs]?|was fur";
const ASKING = re(ASKS);
const EXISTING = re(EXISTS);
// "Is there a … template", "gibt es eine … Vorlage", "suche ein Theme": in so many words.
const WISH = re(`(?:${ASKS})(?: (?!(?:way|moglichkeit|option|setting|einstellung|funktion|feature)${E})[^\\s.?!]+){0,5} (?:${THING})`);
// "a template for …", "Vorlage für …".
const THING_FOR = re(`(?:${THING}) (?:for|fur|zum|zur|uber|about|to (?:plan|track|manage|organi[sz]e))`);
const HOW = /^(?:(?:hi|hallo|hello|hey)[ ,!]+)?(?:(?:kannst du mir (?:sagen|erklaren)|can you (?:tell|explain)(?: me)?)[ ,]+)?(?:wie|how|why|warum|wieso|weshalb|was ist|what(?: i|')s an?|what are|was sind|what do(?:es)?|was macht|was kann)(?![\p{L}\p{N}])/u;
const WHERE = re("wo|where|woher|wohin");
// Doing something with one's own templates, themes, workflows …
const HANDLES = re(
  "create|creating|erstell\\w*|anleg\\w*|lege|delete|deleting|losch\\w*|remove|entfern\\w*|edit\\w*|bearbeit\\w*|chang\\w*|ander\\w*|export\\w*|import\\w*|shar(?:e|ing)|teil(?:e|en)|geteilt|" +
    "publish\\w*|veroffentlich\\w*|install\\w*|renam\\w*|umbenenn\\w*|duplicat\\w*|duplizier\\w*|kopier\\w*|copy|appl(?:y|ies)|anwend\\w*|switch\\w*|wechs\\w*|umschalt\\w*|enable|disable|aktivier\\w*|" +
    "deaktivier\\w*|configur\\w*|konfigurier\\w*|einricht\\w*|einstell\\w*|set ?up|restore|wiederherstell\\w*|backup|sicher(?:e|n)|submit|einreich\\w*|upload\\w*|hochlad\\w*|update|aktualisier\\w*|add|hinzufug\\w*|" +
    "save|speicher\\w*|permission\\w*|berechtigung\\w*|restrict\\w*|move|verschieb\\w*|lock|sperr\\w*|embed\\w*|einbett\\w*|connect\\w*|verbind\\w*|invite|einlad\\w*",
);
const FEATURE = re(
  "way to|moglichkeit|option|options|optionen|setting|settings|einstellung(?:en)?|funktion(?:en)?|feature|features|steps?|schritte?|triggers?|ausloser|blocks?|blocke?|api|limit|limits|grenze|shortcut|shortcuts|tastenkurzel|" +
    "(?:my|our) \\p{L}+|meine?[mnrs]? \\p{L}+|unsere?[mnrs]? \\p{L}+",
);
// A yes/no question about a feature: "Can workflows send reminders?"
const CAN = /^(?:can|could|does|do|may|kann|konnen|darf|geht)(?! (?:you|du|ihr|anyone|someone|jemand)(?![\p{L}]))(?![\p{L}\p{N}])/u;
const TROUBLE = re(
  "does ?n[o']?t|doesn't|don't|won't|can't|cannot|isn't|not (?:working|work|shown|showing|loading)|stopped|broken|error|errors|crash\\w*|fails?|failed|bug|funktionier\\w* nicht|geht nicht|" +
    "nicht (?:mehr|angezeigt|geladen|gefunden)|fehlermeldung|kaputt|absturz|lasst sich nicht|kann (?:ich )?nicht|startet nicht|verschwunden|missing",
);
// Uses somebody may have a template for without saying the word.
const USES = re("fuhren?|verwalten?|planen?|erfassen|organisieren?|track|tracking|manage|plan|organi[sz]e|keep|build|bauen");

// Lower case, no accents, apostrophes and quotes in one form.
const plain = (text: string) =>
  fold(text)
    .replace(/[’‘´`]/g, "'")
    .replace(/[„“”"«»*_()[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

// "strong": asks for something ready-made. "title": only an entry whose
// whole title is in the question. null: no entries at all.
type Mode = "strong" | "title" | null;
type Intent = { mode: Mode; browse: boolean; look: boolean; any: boolean; cards: boolean; official: boolean; kinds: Kind[] };

export function intentOf(question: string): Intent {
  const q = plain(question);
  const thing = {
    marketplace: HAS.marketplace.test(q),
    template: HAS.template.test(q),
    look: HAS.look.test(q),
    cards: HAS.cards.test(q),
    linkRules: HAS.linkRules.test(q),
    flowlet: HAS.flowlet.test(q),
    workflow: HAS.workflow.test(q),
    whiteboard: HAS.whiteboard.test(q),
  };
  const kinds: Kind[] = [];
  if (thing.look) kinds.push("theme", "appearance");
  if (thing.linkRules) kinds.push("link-rules");
  if (thing.flowlet) kinds.push("flowlet");
  if (thing.workflow) kinds.push("workflow");
  if (thing.whiteboard) kinds.push("whiteboard");
  if (thing.cards || HAS.database.test(q)) kinds.push("database");
  if (HAS.document.test(q)) kinds.push("document");
  const named = Object.values(thing).some(Boolean);
  const ready = READY.test(q);
  const how = HOW.test(q);
  const handles = HANDLES.test(q);
  const feature = FEATURE.test(q);
  const wish = WISH.test(q) || ((ready || thing.marketplace) && ASKING.test(q));
  const few = q.split(" ").length <= 4;

  let mode: Mode = null;
  if (named || ready) {
    if (TROUBLE.test(q)) mode = null;
    else if (how) mode = thing.template || thing.marketplace || ready || USES.test(q) ? "title" : null;
    else if (wish) mode = "strong";
    else if (handles || feature) mode = "title";
    else if (THING_FOR.test(q) || (few && !CAN.test(q)) || thing.template || ready) mode = "strong";
    else mode = ASKING.test(q) && !CAN.test(q) ? "strong" : null;
  } else if (!handles && !feature && !TROUBLE.test(q) && (EXISTING.test(q) || USES.test(q))) mode = "title";

  return {
    mode,
    // Without a topic ("Which themes are there?") the most used ones – not
    // for "a whiteboard" or "where are the templates", which ask for Flowplan's own.
    browse: mode === "strong" && wish && !handles && !feature && (!WHERE.test(q) || ready || thing.marketplace) && (thing.marketplace || thing.template || thing.look || thing.flowlet || thing.cards || thing.linkRules || ready),
    // Themes and looks only when asked for (or the marketplace as a whole), and then nothing else.
    look: thing.look && !thing.template,
    any: thing.marketplace && !thing.template && !kinds.length,
    cards: thing.cards,
    official: OFFICIAL.test(q),
    kinds,
  };
}

// The topic words of a question: of the sentence that asks for something
// ready-made when it has any ("I run a bakery. Is there a template for job
// interviews?"), else of the whole question.
export function topicsOf(question: string) {
  const sentences = question.split(/(?<=[.!?])\s+|\n+/).filter((s) => s.trim());
  if (sentences.length > 1) {
    const asking = sentences.filter((s) => intentOf(s).mode === "strong").join(" ");
    const own = asking && topicWords(asking);
    if (own && own.strong.length) return own;
  }
  return topicWords(question);
}
function topicWords(question: string) {
  const all = tokens(question)
    .filter((w) => !GENERIC.has(w))
    .slice(0, MAX_TOPICS);
  return { strong: all.filter((w) => !WEAK.has(w)), weak: all.filter((w) => WEAK.has(w)) };
}

// ---- The entries ----

type Prepared = { entry: MarketplaceEntry; title: string[]; tags: string[]; summary: string[]; titles: string[][]; cards: boolean };
export type MarketplaceIndex = { entries: Prepared[]; df: Map<string, number> };

const CARD_WORDS = [...normSet("karteikarte karteikarten lernkarte lernkarten flashcard flashcards deck")];

export function indexEntries(entries: MarketplaceEntry[]): MarketplaceIndex {
  const df = new Map<string, number>();
  const prepared = entries.map((entry) => {
    const titles = [...new Set([entry.titles.de, entry.titles.en].filter(Boolean))].map(tokens);
    const title = [...new Set(titles.flat())];
    const tags = tokens(entry.tags.join(" "));
    const summary = tokens(`${entry.summary.de} ${entry.summary.en}`);
    const all = new Set([...title, ...tags, ...summary]);
    for (const w of all) df.set(w, (df.get(w) ?? 0) + 1);
    return { entry, title, tags, summary, titles, cards: entry.kind === "database" && CARD_WORDS.some((w) => all.has(w)) };
  });
  return { entries: prepared, df };
}

const byUse = (a: MarketplaceEntry, b: MarketplaceEntry) =>
  Number(b.featured) - Number(a.featured) || b.uses - a.uses || Number(b.official) - Number(a.official) || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0);

function pickWith(index: MarketplaceIndex, intent: Intent, topics: { strong: string[]; weak: string[] }): MarketplaceEntry[] {
  if (!intent.mode) return [];
  const inScope = (p: Prepared) => {
    const isLook = p.entry.kind === "theme" || p.entry.kind === "appearance";
    return (!intent.official || p.entry.official) && (intent.any || (intent.look ? isLook : !isLook));
  };
  const pool = index.entries.filter(inScope);
  const total = topics.strong.length + topics.weak.length;
  if (!total) {
    if (!intent.browse) return [];
    return pool
      .filter((p) => (intent.cards ? p.cards : !intent.kinds.length || intent.kinds.includes(p.entry.kind)))
      .map((p) => p.entry)
      .sort(byUse)
      .slice(0, MAX_ENTRIES_PER_QUESTION);
  }
  // Rare words count more; a word no entry has counts most (it says the
  // question is about something else).
  const n = index.entries.length;
  const idf = (w: string) => {
    let df = index.df.get(w) ?? 0;
    for (const m of meanings.get(w) ?? []) df = Math.max(df, index.df.get(m) ?? 0);
    return Math.log(1 + (n + 1) / (df + 1));
  };
  const weights = new Map([...topics.strong.map((w) => [w, idf(w)] as const), ...topics.weak.map((w) => [w, 0.35 * idf(w)] as const)]);
  const sum = [...weights.values()].reduce((a, b) => a + b, 0);

  // Every topic's words among all words of the entries, compared once.
  const hits = new Map<string, Map<string, number>>();
  for (const w of weights.keys()) {
    const found = new Map<string, number>();
    for (const word of index.df.keys()) {
      const f = fits(w, word);
      if (f) found.set(word, f);
    }
    hits.set(w, found);
  }
  const best = (found: Map<string, number>, list: string[]) => (found.size ? list.reduce((n, w) => Math.max(n, found.get(w) ?? 0), 0) : 0);

  const scored: { entry: MarketplaceEntry; score: number }[] = [];
  for (const p of pool) {
    let score = 0;
    let covered = 0;
    let strongHit = false;
    for (const [w, weight] of weights) {
      const found = hits.get(w)!;
      const title = best(found, p.title);
      const tags = 0.85 * best(found, p.tags);
      const summary = 0.55 * best(found, p.summary);
      const hit = Math.max(title, tags, summary);
      if (!hit) continue;
      score += weight * hit;
      covered += weight;
      if (topics.strong.includes(w)) strongHit = true;
    }
    // A topic of its own must be met, not only "plan" or "list".
    if (!score || (topics.strong.length && !strongHit)) continue;
    if (covered / sum < (intent.mode === "title" ? 0.75 : 0.4) || score / sum < 0.3) continue;
    if (intent.mode === "title") {
      const asked = [...topics.strong, ...topics.weak];
      const whole = p.titles.some((t) => {
        const own = t.filter((w) => !GENERIC.has(w) && !WEAK.has(w));
        return own.length > 0 && !own.every((w) => PLAIN.has(w)) && own.every((w) => asked.some((topic) => fits(topic, w) >= 0.9));
      });
      if (!whole) continue;
    }
    if (intent.kinds.includes(p.entry.kind) && (!intent.cards || p.cards || p.entry.kind !== "database")) score *= 1.4;
    scored.push({ entry: p.entry, score });
  }
  scored.sort((a, b) => b.score - a.score || byUse(a.entry, b.entry));
  return scored
    .filter((s) => s.score >= 0.6 * scored[0].score)
    .slice(0, MAX_ENTRIES_PER_QUESTION)
    .map((s) => s.entry);
}

const FOLLOW_UP = /^(?:und|and|oder|or|what about|how about|auch|also|for|fur|noch|another|eher|lieber|rather)(?![\p{L}\p{N}])/u;

// Whether the entries are needed at all (else the list isn't even loaded).
export const wantsEntries = (question: string, previous = "") => !!intentOf(question).mode || (!!previous && !!intentOf(previous).mode);

// At most five entries for the question, the best first. A follow-up ("And
// for meetings?", "How do I install it?") takes up the previous question.
export function pickEntries(index: MarketplaceIndex, question: string, previous = ""): MarketplaceEntry[] {
  const topics = topicsOf(question);
  const intent = intentOf(question);
  const own = pickWith(index, intent, topics);
  if (own.length || !previous) return own;
  const before = intentOf(previous);
  if (before.mode !== "strong") return [];
  const q = plain(question);
  if (q.split(" ").length > 8) return [];
  if (!topics.strong.length && !topics.weak.length) return pickWith(index, before, topicsOf(previous));
  return FOLLOW_UP.test(q) ? pickWith(index, before, topics) : [];
}

// The building blocks of Flowplan's feature assistant (flowplan#835), as the
// configurator call (lib/configure.ts) needs them: ids, groups, names and
// one-line descriptions, dependencies, the questions and their answers, and
// the catalogue's version. Vendored from the Flowplan server's
// feature-catalog.json by `npm run feature-catalog -- <path or URL>`
// (scripts/feature-catalog.ts) into vendor/feature-catalog.json – committed,
// never fetched at runtime.
import vendored from "../vendor/feature-catalog.json";
import type { FeatureCatalog, Text } from "./feature-catalog-format";

export * from "./feature-catalog-format";


export const CATALOG = vendored as unknown as FeatureCatalog;

// The blocks a proposal may switch (the fixed ones are always on).
export const SWITCHABLE = CATALOG.blocks.filter((b) => !b.fixed);
export const SWITCHABLE_IDS: ReadonlySet<string> = new Set(SWITCHABLE.map((b) => b.id));
export const CATALOG_LOCALES: readonly string[] = CATALOG.locales;
export const isCatalogLocale = (v: unknown): v is string => typeof v === "string" && CATALOG.locales.includes(v);
// A text in `locale`, else English.
export const inLocale = (t: Text, locale: string) => t[locale] ?? t.en;

// npm run feature-catalog -- <path or https URL>
//
// Copies the subset of the Flowplan server's feature-catalog.json that the
// configurator call needs (lib/feature-catalog-format.ts subsetCatalog) into
// vendor/feature-catalog.json. Run it whenever the server's catalogue
// changes and commit the result; the service never fetches it at runtime.
// Examples:
//   npm run feature-catalog -- ../flowplan/feature-catalog.json
//   npm run feature-catalog -- https://raw.githubusercontent.com/yannicschuller/flowplan/main/feature-catalog.json
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { subsetCatalog } from "../lib/feature-catalog-format";

const MAX_BYTES = 2 * 1024 * 1024;

async function read(from: string): Promise<string> {
  if (/^https?:\/\//i.test(from)) {
    const url = new URL(from);
    if (url.protocol !== "https:" && url.hostname !== "localhost" && url.hostname !== "127.0.0.1") throw new Error("Only https URLs (or http on localhost).");
    const response = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new Error(`${url.href}: HTTP ${response.status}`);
    const text = await response.text();
    if (text.length > MAX_BYTES) throw new Error("The catalogue is larger than 2 MB.");
    return text;
  }
  const text = readFileSync(resolve(from), "utf8");
  if (text.length > MAX_BYTES) throw new Error("The catalogue is larger than 2 MB.");
  return text;
}

async function main() {
  const from = process.argv[2];
  if (!from) {
    console.error("Usage: npm run feature-catalog -- <path or https URL of the server's feature-catalog.json>");
    process.exit(2);
  }
  const subset = subsetCatalog(JSON.parse(await read(from)));
  const target = resolve(import.meta.dirname, "..", "vendor", "feature-catalog.json");
  writeFileSync(target, `${JSON.stringify(subset, null, 2)}\n`);
  const switchable = subset.blocks.filter((b) => !b.fixed).length;
  console.log(`vendor/feature-catalog.json: version ${subset.version} (since ${subset.since}), ${subset.blocks.length} blocks (${switchable} switchable), ${subset.questions.length} questions.`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});

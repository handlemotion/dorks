import { readFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const read = (file) => readFileSync(new URL(file, root), "utf8");
const companionConfig = ["config.ts", "parentWatch.ts", "snapshot/assets.ts"];
const documented = read("docs/env.md").split("\n## Companion server", 2)[1]?.split("\n## ", 1)[0] ?? "";
const names = (text, pattern) => new Set(Array.from(text.matchAll(pattern), ([, name]) => name));
const readByCompanion = names(companionConfig.map((file) => read(`apps/server/src/${file}`)).join("\n"), /\benv\.(DORKS_[A-Z0-9_]+)\b/g);
const listed = names(documented, /^\| `(DORKS_[A-Z0-9_]+)` \|/gm);

for (const name of readByCompanion.difference(listed)) {
  console.error(`${name}: add a companion variable row to docs/env.md`);
  process.exitCode = 1;
}
for (const name of listed.difference(readByCompanion)) {
  console.error(`${name}: remove the unused companion variable row from docs/env.md`);
  process.exitCode = 1;
}
if (!process.exitCode) console.log(`Companion environment: ${listed.size} documented variables match configuration`);

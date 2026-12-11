#!/usr/bin/env node
// Prints the CHANGELOG.md section for one version (default: the current one), for the GitHub release body and the
// updater's notes: `node scripts/release-notes.mjs [version]`. With --title, prints the release's title instead (the line under
// `## x.y.z`, else its first change's title), for the GitHub release's name.
import { readFileSync } from "node:fs";
import { notesFor, titleFor } from "@dorks/release/node";

const args = process.argv.slice(2);
const title = args.includes("--title");
const version = args.find((a) => !a.startsWith("--")) ?? JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const text = title ? titleFor(version) : notesFor(version);
if (text === null) {
  console.error(`release-notes: no "## ${version}" in CHANGELOG.md`);
  process.exit(1);
}
console.log(text);

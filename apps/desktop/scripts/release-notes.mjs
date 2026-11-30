#!/usr/bin/env node
// Prints the CHANGELOG.md section for one version (default: the current one), for the GitHub release body and the
// updater's notes: `node scripts/release-notes.mjs [version]`.
import { readFileSync } from "node:fs";
import { notesFor } from "@dorks/release/node";

const version = process.argv[2] ?? JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const notes = notesFor(version);
if (notes === null) {
  console.error(`release-notes: no "## ${version}" in CHANGELOG.md`);
  process.exit(1);
}
console.log(notes);

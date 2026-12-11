#!/usr/bin/env node
// Finishes the CHANGELOG.md section `changeset version` just wrote for the new version (run by `pnpm release:version`):
//   - puts the release's title on the line under `## x.y.z`: the first change's title, which is the first new feature when there is
//     one (Changesets lists minor changes first). Edit that line in the Release Dorks PR to name the release yourself. What's new,
//     dorks.build/changelog and the GitHub release's name read it (@dorks/release's parseChangelog).
//   - names its groups for people, not semver: "New" for minor changes, "Fixes and polish" for patches.
import { readFileSync, writeFileSync } from "node:fs";
import { parseChangelog } from "@dorks/release";
import { CHANGELOG_PATH } from "@dorks/release/node";

const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const markdown = readFileSync(CHANGELOG_PATH, "utf8");
const heading = `## ${version}\n`;
const start = markdown.indexOf(heading);
if (start < 0) {
  console.error(`release-section: no "## ${version}" in CHANGELOG.md`);
  process.exit(1);
}
const bodyStart = start + heading.length;
const next = markdown.indexOf("\n## ", bodyStart);
const end = next < 0 ? markdown.length : next + 1;
let body = markdown
  .slice(bodyStart, end)
  .replace(/^### Major Changes$/m, "### Breaking changes")
  .replace(/^### Minor Changes$/m, "### New")
  .replace(/^### Patch Changes$/m, "### Fixes and polish");

const release = parseChangelog(heading + body).find((r) => r.version === version);
const curated = /^\s*[^\s#-]/.test(body); // a line of text before the first group or change
if (release && !curated) body = `\n${release.headline}\n${body}`;

writeFileSync(CHANGELOG_PATH, markdown.slice(0, bodyStart) + body + markdown.slice(end));
console.log(`release-section: Dorks ${version}: ${release?.headline ?? "(no changes)"}`);

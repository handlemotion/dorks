// Checks the changesets in .changeset, in two ways:
// 1. It assembles the release plan as the release workflow's `changeset version` does, so a changeset it would refuse fails
//    the PR that adds it instead of the release after the merge (#724, #814, #889). The usual one names an unversioned package (no
//    "version", like @dorks/web) next to a versioned one: "Found mixed changeset". Unlike `changeset status`, it does not ask every PR
//    that changes a package to add a changeset, and needs no git history.
// 2. Each summary follows the house rule for release notes (docs/releasing.md, @dorks/release's checkSummary): a short title that
//    names the change, not an area ("Sidebar"), no PR numbers or file names in it, then one or two plain sentences.
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { checkSummary } from "../packages/release/src/rules.ts";

// The changesets libraries the CLI itself uses, resolved from it, so this checks with the versions the release runs.
const cli = createRequire(createRequire(import.meta.url).resolve("@changesets/cli/package.json"));
const load = (name) => import(pathToFileURL(cli.resolve(name)).href);

const [{ getPackages }, { readConfig }, { readPreState }, read, assemble] = await Promise.all([
  load("@manypkg/get-packages"),
  load("@changesets/config"),
  load("@changesets/pre"),
  load("@changesets/read"),
  load("@changesets/assemble-release-plan"),
]);
const readChangesets = read.readChangesets ?? read.default;
const assembleReleasePlan = assemble.assembleReleasePlan ?? assemble.default;

const packages = await getPackages(process.cwd());
const { config, errors } = await readConfig(packages.rootDir, packages);
if (errors?.length) {
  console.error(`.changeset/config.json: ${errors.join("; ")}`);
  process.exit(1);
}
const changesets = await readChangesets(packages.rootDir);
let failed = false;
for (const changeset of changesets) {
  for (const problem of checkSummary(changeset.summary)) {
    console.error(`.changeset/${changeset.id}.md: ${problem}`);
    failed = true;
  }
}
if (failed) {
  console.error("Write release notes as docs/releasing.md says: load the humanizer skill, a short plain title, then one or two sentences.");
  process.exitCode = 1;
}
try {
  const plan = assembleReleasePlan(changesets, packages, config, await readPreState(packages.rootDir));
  const releases = plan.releases.filter((r) => r.type !== "none").map((r) => `${r.name} (${r.type})`);
  console.log(`Changesets: ${changesets.length}; the release would bump ${releases.join(", ") || "nothing"}.`);
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  console.error('A changeset may only name packages with a "version" in their package.json (see docs/releasing.md).');
  process.exit(1);
}

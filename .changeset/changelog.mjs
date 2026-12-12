// The changelog Changesets writes for each changeset (config.json's "changelog"), in the shape What's new, the GitHub release and
// dorks.build/changelog read (@dorks/release's parseChangelog):
//
//   - **Dorks are workspaces with their own Details panel**
//
//     Pick a dork and New session starts a worker in it. ([#916](https://github.com/handlemotion/dorks/pull/916))
//
// A summary's first line is its title and the rest its sentences (docs/releasing.md); an optional `Headline: Composer` line becomes a
// hidden `<!-- headline: Composer -->` after the title, which the release's title is built from. The pull request is looked up from the commit
// that added the changeset, with @changesets/changelog-github's GitHub client (it needs GITHUB_TOKEN, as the release workflow has).
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { splitSummary } from "../packages/release/src/index.ts";

const github = createRequire(createRequire(import.meta.url).resolve("@changesets/changelog-github"));
const [{ getCommitInfo }, { default: base }] = await Promise.all([import(pathToFileURL(github.resolve("@changesets/get-github-info")).href), import("@changesets/changelog-github")]);

export default {
  getDependencyReleaseLine: base.getDependencyReleaseLine,
  getReleaseLine: async (changeset, _type, options) => {
    const { title, body, headline } = splitSummary(changeset.summary);
    const info = changeset.commit && options?.repo ? await getCommitInfo({ commit: changeset.commit, repo: options.repo }) : null;
    const pull = info?.pull?.markdownLink ? `(${info.pull.markdownLink})` : "";
    const text = [body, pull].filter(Boolean).join(" ");
    const indented = text
      .split("\n")
      .map((line) => (line ? `  ${line}` : ""))
      .join("\n");
    const label = headline ? ` <!-- headline: ${headline} -->` : "";
    return text ? `\n\n- **${title}**${label}\n\n${indented}\n` : `\n\n- **${title}**${label}\n`;
  },
};

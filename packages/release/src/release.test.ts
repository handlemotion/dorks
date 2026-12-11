import { describe, expect, it } from "vite-plus/test";
import { parseChangelog, releaseNotes, releaseTitle, splitSummary } from "./index.ts";
import { checkSummary } from "./rules.ts";

const CHANGELOG = `# @dorks/desktop

## 0.51.0

Dorks are workspaces with their own Details panel

### New

- **Dorks are workspaces with their own Details panel**

  Pick a dork and New session starts a worker in it. ([#916](https://github.com/handlemotion/dorks/pull/916))

### Fixes and polish

- **Lists wrap under their words** ([#913](https://github.com/handlemotion/dorks/pull/913))

## 0.49.0

### Minor Changes

- [#907](https://github.com/handlemotion/dorks/pull/907) [\`3f98b3a\`](https://github.com/handlemotion/dorks/commit/3f98b3a) Thanks [@someone](https://github.com/someone)! - Desktop sidebar: back to the sidebar from before.
`;

describe("parseChangelog", () => {
  it("reads the curated title, then each change's title, sentences and PR", () => {
    const [latest] = parseChangelog(CHANGELOG);
    expect(latest).toMatchObject({ version: "0.51.0", headline: "Dorks are workspaces with their own Details panel" });
    expect(latest!.changes).toEqual([
      { title: "Dorks are workspaces with their own Details panel", body: "Pick a dork and New session starts a worker in it.", group: "New", pr: 916 },
      { title: "Lists wrap under their words", body: "", group: "Fixes and polish", pr: 913 },
    ]);
  });

  it("still reads the old one-paragraph entries", () => {
    expect(parseChangelog(CHANGELOG)[1]).toMatchObject({ version: "0.49.0", headline: "Desktop sidebar", changes: [{ pr: 907 }] });
  });

  it("names a release with no curated title after its first change", () => {
    const md = CHANGELOG.replace("\nDorks are workspaces with their own Details panel\n\n### New", "\n### New");
    expect(releaseTitle(md, "0.51.0")).toBe("Dorks are workspaces with their own Details panel");
  });

  it("leaves the title out of the release notes", () => {
    expect(releaseNotes(CHANGELOG, "0.51.0")).toMatch(/^### New\n/);
  });
});

describe("checkSummary", () => {
  const ok = "Dorks are workspaces with their own Details panel\n\nPick a dork and New session starts a worker in it.";
  it("passes a short plain title with a sentence under it", () => {
    expect(checkSummary(ok)).toEqual([]);
    expect(splitSummary(ok).title).toBe("Dorks are workspaces with their own Details panel");
  });
  it.each([
    ["Sidebar\n\nBuild groups are back.", /too vague/],
    ["Desktop sidebar\n\nBuild groups are back.", /too vague/],
    ["Bug fixes and improvements\n\nThings work better.", /too vague/],
    ["Sidebar: build groups are back\n\nThey fold.", /area label/],
    ["Workers open as full chats (#901)\n\nThey do.", /PR number/],
    ["Faster loading in AccountMenu.tsx\n\nIt loads.", /names code or a file/],
    ["Workers open as full chats.\n\nThey do.", /punctuation/],
    ["Workers open as full chats", /no sentences/],
    ["Workers open as full chats\n\nThey open — at once.", /dash/],
    ["Workers open seamlessly as full chats\n\nThey do.", /stock word/],
  ])("flags %j", (summary, problem) => {
    expect(checkSummary(summary).join("\n")).toMatch(problem);
  });
});

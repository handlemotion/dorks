import { describe, expect, it } from "vite-plus/test";
import { parseChangelog, releaseHeadline, releaseNotes, releaseTitle, splitSummary, type Change } from "./index.ts";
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

const change = (headline: string | undefined, group: Change["group"] = "New"): Change => ({ title: `Title of ${headline ?? "x"}`, body: "", group, ...(headline ? { headline } : {}) });

describe("releaseHeadline", () => {
  it("joins the top three labels of what is new", () => {
    expect(releaseHeadline([change("Composer updates"), change("dictation on Teams"), change("dork profiles"), change("Extra")])).toBe("Composer updates, dictation on Teams & dork profiles");
    expect(releaseHeadline([change("Composer"), change("Dork profiles")])).toBe("Composer & Dork profiles");
    expect(releaseHeadline([change("Composer")])).toBe("Composer");
  });
  it("fills in with fixes after what is new", () => {
    expect(releaseHeadline([change("Composer"), change("Restarts", "Fixes and polish")])).toBe("Composer & Restarts");
    expect(releaseHeadline([change("Restarts", "Fixes and polish"), change("Dictation", "Fixes and polish")])).toBe("Restarts & Dictation");
  });
  it("drops labels from the end to stay short", () => {
    expect(releaseHeadline([change("A very long label here"), change("Another long label here"), change("And a third long one")])!.length).toBeLessThanOrEqual(60);
    expect(releaseHeadline([change("A very long label here"), change("Another long label here"), change("And a third long one")])).toBe("A very long label here & Another long label here");
  });
  it("derives a label from the title when there is no headline", () => {
    expect(releaseHeadline([change(undefined), change("Composer")])).toBe("title x & Composer");
    expect(releaseHeadline([])).toBeUndefined();
  });
  it("names 0.56.0 from its four changesets", () => {
    const md = `## 0.56.0

### New

- **Mention a worker or dork with @ to send your message to it**

  Type @ in any chat to pick a worker or dork. ([#1012](https://github.com/handlemotion/dorks/pull/1012))

- **Release titles name the highlights** <!-- headline: Short release titles -->

  Each release is now named after its top new features. ([#1009](https://github.com/handlemotion/dorks/pull/1009))

### Fixes and polish

- **The help menu opens again instead of crashing the app**

  Clicking ? showed "Something went wrong!". ([#1011](https://github.com/handlemotion/dorks/pull/1011))

- **Subagents stop showing as running after they end**

  They now end with their turn. ([#1006](https://github.com/handlemotion/dorks/pull/1006))
`;
    expect(releaseTitle(md, "0.56.0")).toBe("@ mentions, help menu fix & subagents fix");
  });
  it("reads labels from the changelog and hides them from the notes", () => {
    const md = `## 0.55.0

### New

- **Send a message to a worker or a dork from the composer** <!-- headline: Composer updates -->

  One row of buttons. ([#1004](https://github.com/handlemotion/dorks/pull/1004))

- **Dictation is included with Dorks Teams** <!-- headline: dictation on Teams -->

  The mic works without a key.

- **Switch between dorks like browser profiles** <!-- headline: dork profiles -->

  Small balls in the sidebar.

### Fixes and polish

- **A worker whose turn dies restarts it** <!-- headline: Restarts -->

  It carries on.
`;
    expect(releaseTitle(md, "0.55.0")).toBe("Composer updates, dictation on Teams & dork profiles");
    expect(parseChangelog(md)[0]!.changes[0]).toMatchObject({ pr: 1004, body: "One row of buttons.", headline: "Composer updates" });
    expect(releaseNotes(md, "0.55.0")).not.toMatch(/headline/);
  });
  it("lets a curated title win", () => {
    expect(releaseTitle("## 1.0.0\n\nMine\n\n### New\n\n- **Big thing** <!-- headline: Big -->\n", "1.0.0")).toBe("Mine");
  });
});

describe("headline lines", () => {
  const base = "Composer has one row of controls\n\nAttach, model, mic and Send sit in one row.";
  it("splits the label off the summary", () => {
    expect(splitSummary(`${base}\n\nHeadline: Composer updates`)).toEqual({
      title: "Composer has one row of controls",
      body: "Attach, model, mic and Send sit in one row.",
      headline: "Composer updates",
    });
    expect(checkSummary(`${base}\n\nHeadline: Composer updates`)).toEqual([]);
    expect(checkSummary(base)).toEqual([]);
  });
  it.each(["Headline: ", "Headline: Composer, mic and Send", "Headline: One two three four", "Headline: Composer."])("flags %j", (line) => {
    expect(checkSummary(`${base}\n\n${line}`).join("\n")).toMatch(/[Hh]eadline/);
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

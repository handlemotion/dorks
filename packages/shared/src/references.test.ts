import { describe, expect, it } from "vite-plus/test";
import { githubReferenceLabel, linkReferenceLabel, parseReference, splitReferences } from "./references.ts";
import { workerAttachmentMarkdown } from "./cards.ts";

describe("inline references: what a link points at", () => {
  it("reads a worker from the link worker_share returns", () => {
    const target = /\((.*)\)$/.exec(workerAttachmentMarkdown("w-1_a", "Fix login"))![1]!;
    expect(parseReference(target)).toEqual({ kind: "worker", id: "w-1_a" });
    expect(parseReference("dorks-worker:")).toBeUndefined();
    expect(parseReference("dorks-worker:a b")).toBeUndefined();
    expect(parseReference("dorks-worker:" + "a".repeat(65))).toBeUndefined();
  });

  it("reads a GitHub pull request or issue, whatever follows its number", () => {
    expect(parseReference("https://github.com/acme/shop/pull/981")).toEqual({ kind: "github", type: "pull", owner: "acme", repo: "shop", number: 981, url: "https://github.com/acme/shop/pull/981" });
    expect(parseReference("https://www.github.com/acme/shop.js/issues/7#issuecomment-1")).toMatchObject({ kind: "github", type: "issue", repo: "shop.js", number: 7 });
    expect(parseReference("https://github.com/acme/shop/pull/981/files?w=1")).toMatchObject({ kind: "github", type: "pull", number: 981 });
  });

  it("reads everything else on the web as a plain link, GitHub pages that are not a PR or an issue too", () => {
    expect(parseReference("https://github.com/acme/shop")).toEqual({ kind: "link", url: "https://github.com/acme/shop", domain: "github.com", origin: "https://github.com" });
    expect(parseReference("https://github.com/acme/shop/pull/new")).toMatchObject({ kind: "link" });
    expect(parseReference("https://gist.github.com/acme/shop/pull/1")).toMatchObject({ kind: "link", domain: "gist.github.com" });
    expect(parseReference("http://www.Example.com:8080/a?b#c")).toEqual({ kind: "link", url: "http://www.example.com:8080/a?b#c", domain: "example.com", origin: "http://www.example.com:8080" });
  });

  it("is nothing for an anchor, mail, a file path or script", () => {
    for (const href of ["#top", "mailto:a@b.co", "docs/notes.md", "/tmp/card.png", "javascript:alert(1)", "https://", ""]) expect(parseReference(href), href).toBeUndefined();
  });
});

describe("inline references: their words", () => {
  const pr = parseReference("https://github.com/acme/shop/pull/981") as Extract<ReturnType<typeof parseReference>, { kind: "github" }>;
  it("names a PR by its number in the thread's own repository, and with its repository elsewhere", () => {
    expect(githubReferenceLabel(pr)).toBe("#981");
    expect(githubReferenceLabel(pr, ["Acme/Shop"])).toBe("#981");
    expect(githubReferenceLabel(pr, ["acme/site"])).toBe("acme/shop#981");
  });

  it("keeps a link's words, and shortens a bare URL to its address", () => {
    expect(linkReferenceLabel("the docs", "https://docs.example/a")).toBe("the docs");
    expect(linkReferenceLabel("https://www.docs.example/a/", "https://www.docs.example/a/")).toBe("docs.example/a");
    expect(linkReferenceLabel("", "https://docs.example/")).toBe("docs.example");
  });
});

describe("inline references: addresses in plain text", () => {
  it("cuts a typed message at its URLs, leaving the sentence's punctuation and brackets as text", () => {
    expect(splitReferences("See https://github.com/acme/shop/pull/981, then (https://docs.example/a_(b)). Done")).toEqual([
      { text: "See " },
      { url: "https://github.com/acme/shop/pull/981" },
      { text: ", then (" },
      { url: "https://docs.example/a_(b)" },
      { text: "). Done" },
    ]);
    expect(splitReferences("no links here")).toEqual([{ text: "no links here" }]);
    expect(splitReferences("https://a.example")).toEqual([{ url: "https://a.example" }]);
    expect(splitReferences("")).toEqual([]);
  });
});

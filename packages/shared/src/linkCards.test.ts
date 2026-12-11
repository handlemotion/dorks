import { describe, expect, it } from "vite-plus/test";
import { LINK_CARD, linkCardMarkdown, parseLinkCard, WORKER_ATTACHMENT, workerAttachmentMarkdown } from "./cards.ts";

describe("link cards", () => {
  it("writes a markdown link titled dorks-link, its URL kept one token and its words on one line", () => {
    expect(linkCardMarkdown("https://github.com/acme/shop/pull/12", "PR #12: Fix login")).toBe(`[PR #12: Fix login](https://github.com/acme/shop/pull/12 "${LINK_CARD}")`);
    expect(linkCardMarkdown("https://en.wikipedia.org/wiki/Foo_(bar)", "Foo [bar]\nbaz")).toBe('[Foo bar baz](https://en.wikipedia.org/wiki/Foo_%28bar%29 "dorks-link")');
    expect(linkCardMarkdown("https://example.com/", "  ")).toBe('[https://example.com/](https://example.com/ "dorks-link")');
  });

  it("parses a card and refuses one without its domain or flag", () => {
    expect(parseLinkCard({ url: "https://example.com/", domain: "example.com", unfurled: false })).toEqual({ url: "https://example.com/", domain: "example.com", unfurled: false });
    expect(parseLinkCard({ url: "https://example.com/", unfurled: true })).toBeUndefined();
    expect(parseLinkCard({ url: "https://example.com/", domain: "example.com" })).toBeUndefined();
  });
});

describe("worker attachments", () => {
  it("writes a markdown link to the worker's id, its title on one line with no brackets", () => {
    expect(workerAttachmentMarkdown("w-1", "Fix [login]\nflow")).toBe(`[Fix login flow](${WORKER_ATTACHMENT}w-1)`);
    expect(workerAttachmentMarkdown("w-1", "  ")).toBe("[Worker](dorks-worker:w-1)");
  });
});

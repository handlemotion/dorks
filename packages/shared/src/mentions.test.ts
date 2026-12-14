import { describe, expect, it } from "vite-plus/test";
import { chatMention, githubMentionTarget, prMention, repoMention, splitChatMentions, splitMentions } from "./mentions.ts";

describe("pull request and repository mentions", () => {
  it("names a PR by owner/name#number with its address, a repository by owner/name with its address", () => {
    expect(prMention("acme/web", 1234)).toBe("@[acme/web#1234](https://github.com/acme/web/pull/1234)");
    expect(repoMention("acme/web")).toBe("@[acme/web](https://github.com/acme/web)");
  });

  it("splits a message at chat, PR and repository mentions alike", () => {
    const text = `ask ${chatMention("w1", "Fix login")} about ${prMention("acme/web", 12)} in ${repoMention("acme/api")}.`;
    expect(splitMentions(text)).toEqual([
      { text: "ask " },
      { id: "w1", title: "Fix login" },
      { text: " about " },
      { url: "https://github.com/acme/web/pull/12", title: "acme/web#12", github: { kind: "pull", repo: "acme/web", number: 12, url: "https://github.com/acme/web/pull/12" } },
      { text: " in " },
      { url: "https://github.com/acme/api", title: "acme/api", github: { kind: "repo", repo: "acme/api", url: "https://github.com/acme/api" } },
      { text: "." },
    ]);
    // Chat mentions alone still read the same: a PR is not a chat (Send to never reaches one).
    expect(splitChatMentions(text).filter((p) => "id" in p)).toEqual([{ id: "w1", title: "Fix login" }]);
  });

  it("leaves any other link written like a mention as text", () => {
    expect(splitMentions("@[x](https://evil.example/acme/web)")).toEqual([{ text: "@[x](https://evil.example/acme/web)" }]);
    expect(githubMentionTarget("https://github.com/acme/web/issues/3")).toBeUndefined();
    expect(githubMentionTarget("https://github.com/acme/web/pull/3")).toEqual({ kind: "pull", repo: "acme/web", number: 3, url: "https://github.com/acme/web/pull/3" });
  });
});

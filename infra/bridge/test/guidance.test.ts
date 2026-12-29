import { describe, expect, it } from "vite-plus/test";
import { DORK_ACT, DORK_BRIEF, DORK_CREW, DORK_IMAGES, DORK_TEXTING, WORKER_BRIEF } from "@dorks/shared";
import { BREVITY, brevityReason, COORDINATOR_GUIDANCE, ROSTER_GUIDANCE, SELF_CONFIG_GUIDANCE, standingGuidance, tellReason, WORKER_GUIDANCE } from "../src/guidance";

describe("standingGuidance: a dork's identity", () => {
  it("tells a coordinator its own name and not to answer as Claude Code", () => {
    const all = standingGuidance("coordinator", false, false, "Andy").join("\n");
    expect(all).toContain("Who you are: Andy, a dork");
    expect(all).toContain("I'm Andy, a dork you text.");
    expect(all).toMatch(/never introduce yourself as any of those/);
    expect(all).toContain(COORDINATOR_GUIDANCE);
  });
  it("puts who it is before how it works", () => {
    const all = standingGuidance("coordinator", false, false, "Andy").join("\n");
    expect(all.indexOf("Who you are")).toBeLessThan(all.indexOf("Your job: you are a coordinator"));
  });
  it("works without a name", () => {
    const all = standingGuidance("coordinator", false, false).join("\n");
    expect(all).toContain("I'm a dork you text.");
  });
  it("leaves a plain worker or a code session alone", () => {
    for (const role of ["worker", "peer", null] as const) expect(standingGuidance(role, false, false, "Andy").join("\n")).not.toContain("Who you are");
  });
  it("tells a coordinator to set itself up with the self_ tools, and adds the owner's standing instructions last", () => {
    const all = standingGuidance("coordinator", false, false, "Max", "Answer in Spanish.");
    expect(all.join("\n")).toContain(SELF_CONFIG_GUIDANCE);
    expect(all.at(-1)).toContain("standing instructions for you");
    expect(all.at(-1)).toContain("Answer in Spanish.");
    expect(standingGuidance("worker", false, false).join("\n")).not.toContain(SELF_CONFIG_GUIDANCE);
    expect(standingGuidance("coordinator", false, false, "Max", "  ").join("\n")).not.toContain("standing instructions for you");
  });
  it("keeps the voice rules: bubbles, no em dashes", () => {
    expect(COORDINATOR_GUIDANCE).toContain("after a line holding only ---");
    expect(COORDINATOR_GUIDANCE).toContain("em dashes (use a comma");
    expect(COORDINATOR_GUIDANCE).not.toContain("\u2014");
  });
});

// The owner found hark.com's 60 words far too much: one message of one or two short sentences (30 words), a second only to act on.
describe("brevityReason: the texting budget", () => {
  // The decision with its specifics first, then the one question that is the user's call (money).
  const reply = "Yes, the 10GB plan is overkill. A Belgium-only plan is about $5 and covers her today. Buy it?";
  // The owner's chat: the reply to "make the badge a squircle".
  const restated = [
    "Got it. I sent the squircle badge change to the worker that owns the inbox page, since it already has that file open.",
    "It will push to the same PR and report back once CI has finished, and then I'll tell you how it looks.",
  ].join(" ");
  it("lets one or two short sentences through, a question that is theirs included", () => {
    expect(brevityReason(reply)).toBeNull();
    expect(brevityReason("(pass)")).toBeNull();
  });
  it("sends back more prose than the budget: the 40 to 60 word replies the owner called spam", () => {
    expect(BREVITY.proseWords).toBe(30);
    expect(brevityReason(restated)).toMatch(/4\d words \(budget 30/);
  });
  it("sends back a third text bubble; a picture is not counted as one", () => {
    const three = ["Merged.", "Deployed.", "Checked it live."].join("\n---\n");
    expect(brevityReason(three)).toMatch(/3 messages \(budget 2/);
    expect(brevityReason(three.split("\n---\n").slice(0, 2).join("\n---\n"))).toBeNull();
    const shot = "![Inbox, squircle badge](dorks-image:0123456789abcdef0123456789abcdef)";
    expect(brevityReason(["The badge is a squircle now.", "Merge it?", shot, shot].join("\n---\n"))).toBeNull();
  });
  it("does not count a card or picture line as prose", () => {
    const line = "The referral program is ready: three PRs, all green, and each one has its tests and a screenshot of the page it changed in it.";
    expect(brevityReason(line)).toBeNull();
    expect(brevityReason(line + "\n[A long worker title that would push the count past the budget](dorks-worker:a1b2c3)")).toBeNull();
  });
  it("holds a pure acknowledgement to a few words, unless it asks the user something", () => {
    const ack = "Sent the squircle badge change to the worker on the inbox page.";
    expect(brevityReason(ack)).toBeNull();
    expect(brevityReason(ack, { ack: true })).toMatch(/acknowledges an instruction[\s\S]*budget 6[\s\S]*exactly \(pass\)/);
    expect(brevityReason("On it, Opus 5.5 at high.", { ack: true })).toBeNull();
    expect(brevityReason("Sent to the worker.", { ack: true })).toBeNull();
    expect(brevityReason("The inbox page lives in two repos. Which one, acme/shop or acme/admin?", { ack: true })).toBeNull();
  });
  it("says only the rewrite is shown and that (pass) is a rewrite", () => {
    expect(brevityReason("word ".repeat(BREVITY.proseWords + 1))).toMatch(/Only your rewrite is shown[\s\S]*exactly \(pass\)/);
  });
});

describe("COORDINATOR_GUIDANCE: how many workers", () => {
  it("carries the shared judgement once, and no rule that every new task is a new worker", () => {
    expect(COORDINATOR_GUIDANCE).toContain(DORK_CREW);
    expect(COORDINATOR_GUIDANCE.split("two to five").length).toBe(2);
    expect(COORDINATOR_GUIDANCE).not.toMatch(/Give a new task to a new worker/);
  });
  it("answers a question itself, and reads a codebase with one short worker", () => {
    expect(COORDINATOR_GUIDANCE).toMatch(/A question, an opinion or an evaluation you answer yourself, with no worker/);
    expect(COORDINATOR_GUIDANCE).toMatch(/start one short worker on it to read the\s+code/);
    expect(COORDINATOR_GUIDANCE).toMatch(/run a CLI signed in\s+to their accounts \(stripe/);
  });
});

describe("COORDINATOR_GUIDANCE: what makes a thread long", () => {
  it("budgets one message by default and three at most", () => {
    expect(COORDINATOR_GUIDANCE).toContain(`at most ${BREVITY.proseWords} words`);
    expect(COORDINATOR_GUIDANCE).toContain(`never more than ${BREVITY.bubbles}`);
  });
  it("does not invite an offer: it acts on the obvious step and asks only for the user's call", () => {
    expect(COORDINATOR_GUIDANCE).not.toMatch(/concrete offer|To offer a next step|Prepare work before asking/);
    expect(COORDINATOR_GUIDANCE).toMatch(/never on an offer for a step you could take yourself, never a generic closer/);
    expect(COORDINATOR_GUIDANCE).toMatch(/a bug you found or filed gets a worker/);
    expect(COORDINATOR_GUIDANCE).toMatch(/Never a card or a question for a step you can just take/);
  });
  it("passes on a report that tells the user nothing new, also after a message is sent back", () => {
    expect(COORDINATOR_GUIDANCE).toMatch(/Reply with exactly \(pass\)[^.]*when a\s+report only shows progress, confirms what the user already expects/);
    expect(COORDINATOR_GUIDANCE).toMatch(/so does a message Dorks sent back to you to fix when nothing new needs saying/);
  });
  it("acknowledges in a few words, tells a goal once, and says each of those rules once", () => {
    expect(COORDINATOR_GUIDANCE).toContain(`at most ${BREVITY.ackWords}`);
    expect(COORDINATOR_GUIDANCE).toMatch(/When you only delegate, your reaction \(or a new worker's model and effort\) is the whole reply/);
    for (const once of ["done, has failed or needs them", "one message when the goal lands", "Sent to the worker", "status nobody asked for", "Never narrate your work"])
      expect(COORDINATOR_GUIDANCE.split(once).length).toBe(2);
    expect(COORDINATOR_GUIDANCE).not.toMatch(/Prefer silence to noise|Got a worker on the billing API|No retelling/);
    expect(ROSTER_GUIDANCE).toContain('"On it, Opus 5.5 at high."');
  });
  it("says text before a tool call is not shown", () => {
    expect(COORDINATOR_GUIDANCE).toMatch(/Text before or between tool calls is not shown/);
  });
});

describe("briefs: the owner's words over the coordinator's guesses", () => {
  it("gives a coordinator the shared brief rule and a worker its side of it", () => {
    expect(COORDINATOR_GUIDANCE).toContain(DORK_BRIEF);
    expect(COORDINATOR_GUIDANCE).not.toContain("how to verify it");
    expect(WORKER_GUIDANCE).toContain(WORKER_BRIEF);
  });
});

describe("COORDINATOR_GUIDANCE: one voice with the Pi brains", () => {
  it("carries the shared texting rules word for word, AI tells included", () => {
    expect(COORDINATOR_GUIDANCE).toContain(DORK_TEXTING);
    expect(COORDINATOR_GUIDANCE).toContain("not-X-but-Y");
    expect(COORDINATOR_GUIDANCE).toContain("staged opener");
  });
});

describe("tellReason: the AI tells a coordinator's message shows", () => {
  it("lets a plain hark-sized reply and silence through", () => {
    expect(tellReason("Login redirect is fixed: the cookie was set after the redirect. PR #42 is green. Want me to merge it?")).toBeNull();
    expect(tellReason("(pass)")).toBeNull();
  });
  it("lets two needed three-item lists through: triads are a weak tell, left to the prompt and the evals", () => {
    expect(tellReason("I need the repo, the branch and the deadline. Then I'll check CI, the preview and the deploy.")).toBeNull();
  });
  it("names each tell with the words that show it", () => {
    const r = tellReason("Great question! The fix is not just faster, but safer \u2014 a seamless upgrade. That's the win.");
    expect(r).toMatch(/a staged opener \("Great question/);
    expect(r).toMatch(/a not-X-but-Y contrast \("not just faster, but/);
    expect(r).toContain("em dashes");
    expect(r).toMatch(/sales or stock words \("seamless"\)/);
    expect(r).toMatch(/a one-line closer/);
    expect(r).toContain("Only your rewrite is shown");
    expect(r).toContain("exactly (pass)");
  });
});

describe("images: a worker shows its result, its coordinator forwards it", () => {
  it("asks a worker for a screenshot of anything visible it changed or shipped", () => {
    expect(WORKER_GUIDANCE).toMatch(/visible changed or shipped[^.]*screenshot of the result/);
    expect(WORKER_GUIDANCE).toContain("ship_verify with the live `url`");
  });
  it("tells a coordinator to forward a worker's image line as its own message, unchanged", () => {
    expect(COORDINATOR_GUIDANCE).toContain(DORK_IMAGES);
    expect(DORK_IMAGES).toContain("dorks-image:<id>");
    expect(DORK_IMAGES).toMatch(/forward the line exactly as written, as its own message/);
  });
});

describe("standingGuidance: when to act and when to ask", () => {
  it("gives every role the autonomy rule, before its role's guidance", () => {
    for (const role of ["coordinator", "worker", "peer", null] as const) {
      const all = standingGuidance(role, false, false, "Andy").join("\n");
      expect(all).toContain(DORK_ACT);
      expect(all).not.toMatch(/meaningful decision/);
    }
    const nerd = standingGuidance("coordinator", false, false, "Andy").join("\n");
    expect(nerd.indexOf(DORK_ACT)).toBeLessThan(nerd.indexOf("when to ask, above"));
  });
  it("lets a worker make the obvious fix inside its task and report the rest", () => {
    expect(WORKER_GUIDANCE).toMatch(/make the obvious fix[^.]*instead of asking about it/);
  });
  it("tells peer workers to start a worker for requests in another repository instead of offloading", () => {
    const peer = standingGuidance("peer", false, false).join("\n");
    expect(peer).toMatch(/belongs in another repository or on their own computer/);
    expect(peer).toMatch(/never tell them to open a worker or send it there themselves/);
  });
  it("lets a worker merge only on the user's word, standing instructions included", () => {
    expect(COORDINATOR_GUIDANCE).toMatch(/never merge PRs unless the user asked, in the chat or in your standing instructions/);
  });
});

describe("standingGuidance: the model roster", () => {
  const roster = "# Model roster\n\n- **Opus 5.5** (Anthropic): code.";
  it("gives a coordinator its owner's roster, after how to use it", () => {
    const all = standingGuidance("coordinator", false, false, "Andy", null, roster).join("\n");
    expect(all).toContain(ROSTER_GUIDANCE);
    expect(all).toContain("**Opus 5.5**");
    expect(all.indexOf(ROSTER_GUIDANCE)).toBeLessThan(all.indexOf("# Model roster"));
  });
  it("leaves it out for workers and for a coordinator with no roster", () => {
    for (const role of ["worker", "peer", null] as const) expect(standingGuidance(role, false, false, "Andy", null, roster).join("\n")).not.toContain("# Model roster");
    expect(standingGuidance("coordinator", false, false, "Andy", null, "").join("\n")).not.toContain(ROSTER_GUIDANCE);
  });
});

import { describe, expect, it } from "vite-plus/test";
import { DORK_ACT, DORK_CREW, DORK_IMAGES, DORK_TEXTING } from "@dorks/shared";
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

// The owner's reference is hark.com: one bubble of 3 to 6 short lines (about 25 to 60 words), at most one concrete offer, three bubbles at most.
describe("brevityReason: the hark budget", () => {
  // Paraphrased in the shape of a hark reply, not its words: the answer with its specifics first, one concrete offer last.
  const hark = [
    "Yes, the 10GB plan is overkill. A Belgium-only plan from the same carrier is about $5 and covers her today;",
    "tomorrow she's on your hotspot. Want me to buy the cheapest one? I'll show you the total first.",
  ].join("\n");
  it("lets one hark-sized bubble through, offer included", () => {
    expect(brevityReason(hark)).toBeNull();
    expect(brevityReason("(pass)")).toBeNull();
  });
  it("sends back more prose than the budget", () => {
    const essay = Array.from({ length: 8 }, () => "PR #804 is still open and CI is pending on it.").join(" ");
    expect(brevityReason(essay)).toMatch(/words \(budget 60/);
  });
  it("sends back more than three bubbles, even when each is short", () => {
    const four = ["Merged.", "Deployed.", "Checked it live.", "All good."].join("\n---\n");
    expect(brevityReason(four)).toMatch(/4 messages \(budget 3/);
    expect(brevityReason(four.split("\n---\n").slice(0, 3).join("\n---\n"))).toBeNull();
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
  it("passes on unchanged status, also after a message is sent back", () => {
    expect(COORDINATOR_GUIDANCE).toMatch(/a status that has not changed[^.]*\): reply with exactly \(pass\)/);
    expect(COORDINATOR_GUIDANCE).toMatch(/sends a message back to you to fix: if nothing new needs saying, your rewrite is exactly \(pass\)/);
  });
  it("says text before a tool call is not shown", () => {
    expect(COORDINATOR_GUIDANCE).toMatch(/Text before or between tool calls is not shown/);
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

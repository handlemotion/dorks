import { describe, expect, it } from "vite-plus/test";
import { BREVITY, brevityReason, COORDINATOR_GUIDANCE, SELF_CONFIG_GUIDANCE, standingGuidance } from "../src/guidance";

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
    expect(COORDINATOR_GUIDANCE).toContain("no em dashes");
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

describe("COORDINATOR_GUIDANCE: what makes a thread long", () => {
  it("budgets one message by default and three at most", () => {
    expect(COORDINATOR_GUIDANCE).toContain(`about ${BREVITY.proseWords} words`);
    expect(COORDINATOR_GUIDANCE).toContain(`never more than ${BREVITY.bubbles}`);
  });
  it("allows one concrete offer, not a generic closer", () => {
    expect(COORDINATOR_GUIDANCE).toContain("Want me to merge it once CI is green?");
    expect(COORDINATOR_GUIDANCE).toMatch(/never a generic closer/);
  });
  it("passes on unchanged status, also after a message is sent back", () => {
    expect(COORDINATOR_GUIDANCE).toMatch(/a status that has not changed[^.]*\): reply with exactly \(pass\)/);
    expect(COORDINATOR_GUIDANCE).toMatch(/sends a message back to you to fix: if nothing new needs saying, your rewrite is exactly \(pass\)/);
  });
  it("says text before a tool call is not shown", () => {
    expect(COORDINATOR_GUIDANCE).toMatch(/Text before or between tool calls is not shown/);
  });
});

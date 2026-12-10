import { describe, expect, it } from "vite-plus/test";
import { COORDINATOR_GUIDANCE, standingGuidance } from "../src/guidance";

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
  it("keeps the voice rules: bubbles, no em dashes", () => {
    expect(COORDINATOR_GUIDANCE).toContain("--- between messages");
    expect(COORDINATOR_GUIDANCE).toContain("no em dashes");
    expect(COORDINATOR_GUIDANCE).not.toContain("\u2014");
  });
});

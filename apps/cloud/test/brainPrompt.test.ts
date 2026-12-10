import { describe, expect, it } from "vite-plus/test";
import { brainPrompt } from "../src/runtime/brainPrompt";

describe("brainPrompt", () => {
  it("names the dork and never lets it be Claude Code", () => {
    const p = brainPrompt("Andy");
    expect(p).toContain("I'm Andy, a dork you text.");
    expect(p).toMatch(/never introduce yourself as any of those/);
  });
  it("keeps delegation and the texting voice", () => {
    const p = brainPrompt(null);
    expect(p).toContain("dork_create");
    expect(p).toContain("(pass)");
    expect(p).toContain("no em dashes");
    expect(p).not.toContain("\u2014");
  });
});

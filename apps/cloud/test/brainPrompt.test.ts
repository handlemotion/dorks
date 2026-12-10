import { describe, expect, it } from "vite-plus/test";
import { brainPrompt } from "../src/runtime/brainPrompt";

describe("brainPrompt", () => {
  it("names the dork and never lets it be Claude Code", () => {
    const p = brainPrompt("Andy");
    expect(p).toContain("I'm Andy, a dork you text.");
    expect(p).toMatch(/never introduce yourself as any of those/);
  });
  it("keeps research and repository reads in the thread, and workers for changes with a PR", () => {
    const p = brainPrompt("Andy");
    expect(p).toContain("codemode");
    expect(p).toMatch(/never start a worker for them/);
    expect(p).toMatch(/Only a change to a repository that ends in a pull request/);
  });
  it("keeps delegation and the texting voice", () => {
    const p = brainPrompt(null);
    expect(p).toContain("dork_create");
    expect(p).toContain("(pass)");
    expect(p).toContain("em dashes (use a comma");
    expect(p).toContain("not-X-but-Y");
    expect(p).not.toContain("\u2014");
  });
});

import { describe, expect, it } from "vite-plus/test";
import { DORK_BRIEF, DORK_CREW } from "@dorks/shared/dorkVoice";
import { rosterMarkdown } from "@dorks/shared/roster";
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
  it("judges how many workers to run: related asks share one, independent work gets its own", () => {
    const p = brainPrompt("Andy");
    expect(p).toContain(DORK_CREW);
    expect(p).toContain("tools.dork_send({ id, text })");
  });
  it("hands over the owner's ask with forward and no design of its own", () => {
    expect(brainPrompt("Andy")).toContain(DORK_BRIEF);
  });
  it("says when to write, the ack and the pass once each (the shared texting rules), and lets an unverified detail be dropped", () => {
    const p = brainPrompt("Andy");
    for (const once of ["done, has failed or needs them", "one message when the goal lands", "Sent to the worker", "Never narrate your work"]) expect(p.split(once).length).toBe(2);
    expect(p).not.toMatch(/A report that only shows progress gets exactly \(pass\)/);
    expect(p).toMatch(/A detail you cannot check and the user does not need is left out/);
  });
  it("keeps delegation and the texting voice", () => {
    const p = brainPrompt(null);
    expect(p).toContain("dork_create");
    expect(p).toContain("(pass)");
    expect(p).toContain("em dashes (use a comma");
    expect(p).toContain("not-X-but-Y");
    expect(p).not.toContain("\u2014");
  });
  it("picks the workers' models from the owner's guide, only when there is one", () => {
    const md = rosterMarkdown({ guide: "Opus for code, Astra for review. Claude writes all code.", source: "custom" }, { claude: true, codex: false, antigravity: false });
    const p = brainPrompt("Andy", md);
    expect(p).toContain("model guide");
    expect(p).toContain("Claude writes all code");
    expect(p).toContain('- Opus 5.6 (Anthropic, model "opus")');
    expect(p).not.toContain("- Astra 6.2");
    expect(p).not.toContain("\u2014");
    expect(brainPrompt("Andy")).not.toContain("model guide");
  });
  it("runs a task on the best connected model when the provider a rule prefers is not connected, and says so once", () => {
    const md = rosterMarkdown({ guide: "Opus for code, Sol for review. Claude writes all code.", source: "custom" }, { claude: false, codex: true, antigravity: false });
    const p = brainPrompt("Andy", md);
    expect(p).toContain("do not refuse");
    expect(p).toContain("Refuse only when no listed model can run the task");
    expect(p).toContain("- code: Your guide prefers Claude for code, but Claude Code isn't connected.");
  });
  it("stays out of direct owner-worker chats instead of re-enforcing the owner's prompt", () => {
    const p = brainPrompt("Andy");
    expect(p).toMatch(/Stay out of direct owner-worker chats/);
    expect(p).toMatch(/do not use tools\.dork_send to repeat, re-enforce, or follow up on their prompt/);
  });
  it("acts on casual external-service requests via vault, local signed-in CLIs or computer_task instead of giving DIY advice", () => {
    const p = brainPrompt("Andy");
    expect(p).toMatch(/run a CLI signed in to their accounts like stripe/);
    expect(p).toMatch(/When the owner asks for something in an external service or their own account/);
    expect(p).toMatch(/do it rather than explaining how they can/);
    expect(p).not.toContain("\u2014");
  });
});

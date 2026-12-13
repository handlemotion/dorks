// Opt-in: a dork moved from Claude Code to Antigravity through the REAL CLIs (fake transport, local git remote). Skipped unless both
// credentials are present:
//   CLAUDE_CODE_OAUTH_TOKEN=… GEMINI_API_KEY=… pnpm --filter @dorks/bridge exec vp test run test/live-switch.test.ts
// One short Claude turn, then the configure the Worker sends after a switch (dorks-cloud agentSwitch.ts: another provider, no session
// to resume, a handoff), then one Gemini turn that can only answer from the handoff. LIVE_AGY_MODEL names the agy slug.
import { mkdirSync } from "node:fs";
import { afterAll, describe, expect, it } from "vite-plus/test";
import { Bridge } from "../src/bridge";
import { loadConfig } from "../src/config";
import { makeLogger, Redactor } from "../src/redact";
import { builtCli, FakeTransport, makeRemote, tmp, waitFor } from "./helpers";

const claude = process.env.CLAUDE_CODE_OAUTH_TOKEN;
const gemini = process.env.GEMINI_API_KEY;

describe.skipIf(!claude || !gemini)("a dork moved from Claude Code to Antigravity", () => {
  let bridge: Bridge | undefined;
  afterAll(() => bridge?.stop(1000));

  it("answers its next message on Gemini, in a fresh session that knows what the Claude session was told", async () => {
    const home = tmp("live-home-");
    mkdirSync(home, { recursive: true });
    const state = tmp("live-state-");
    const hostEnv: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      HOME: home,
      DORK_ID: "live_switch",
      DORKS_WORKER_URL: "https://worker.example.com",
      BRIDGE_SECRET: "c".repeat(64),
      DORKS_STATE_DIR: state,
      DORKS_SOCK_DIR: state,
      DORKS_WORKDIR: tmp("live-work-"),
      DORKS_GIT_BASE_URL: makeRemote().baseUrl,
    };
    const t = new FakeTransport();
    t.configureFrame = {
      t: "configure",
      provider: "claude",
      model: "opus",
      effort: "low",
      role: "coordinator",
      name: "Wren",
      ghToken: "ghs_live_unused",
      repo: null,
      resumeSessionId: null,
      env: { CLAUDE_CODE_OAUTH_TOKEN: claude!, GEMINI_API_KEY: gemini! },
    };
    const redactor = new Redactor();
    const logs: string[] = [];
    bridge = new Bridge({ cfg: loadConfig(hostEnv), transport: t, log: makeLogger("live", redactor, (l) => logs.push(l)), redactor, baseEnv: hostEnv, selfCommand: [process.execPath, builtCli()] });
    await bridge.start();
    t.emit([{ cid: "cfg1", frame: { t: "fetch_configure" } }]);
    await waitFor(() => t.of("ready").length, "ready on Claude", 120_000);

    const idle = () => t.events().filter((e) => (e.raw as any).state === "idle").length;
    const inits = () =>
      t
        .events()
        .filter((e) => (e.raw as any).subtype === "init")
        .map((e) => e.raw as any);
    const answers = () =>
      t
        .events()
        .filter((e) => (e.raw as any).type === "assistant")
        .flatMap((e) => ((e.raw as any).message?.content ?? []) as { type: string; text?: string }[])
        .filter((c) => c.type === "text")
        .map((c) => c.text ?? "");

    const asked = "Remember this codeword for later: heron-42. Reply with just OK.";
    t.emit([{ cid: "m1", frame: { t: "user_message", id: "m1", text: asked } }]);
    await waitFor(() => idle() >= 1, "the Claude turn", 180_000);
    const onClaude = answers().join(" ");
    console.log("Claude init:", JSON.stringify(inits().map((i) => ({ model: i.model, session: i.session_id }))));
    console.log("Claude answered:", onClaude);
    expect(inits()[0]?.model ?? "").toMatch(/opus/i);

    // The Worker's switch (agentSwitch.ts): Antigravity, the old session forgotten, the handoff from the transcript.
    const before = inits().length;
    t.configureFrame = {
      ...t.configureFrame,
      provider: "antigravity",
      model: process.env.LIVE_AGY_MODEL || "gemini-4-neon-high",
      effort: undefined,
      resumeSessionId: null,
      handoff: [
        "## Handoff",
        "Until now you ran on Claude Code (Opus 5.5). The owner moved you to Antigravity (Gemini Neon), so this is a fresh session: your earlier session's history did not come with you. This note is what you need from it. Carry on as the same dork; mention the move only if asked.",
        "",
        "The recent conversation, oldest first:",
        `- Owner: ${asked}`,
        `- You: ${onClaude.replace(/\s+/g, " ").trim()}`,
      ].join("\n"),
    };
    t.emit([{ cid: "cfg2", frame: { t: "fetch_configure" } }]);
    await waitFor(() => logs.some((l) => l.includes("agent started") && l.includes("new session")) && t.of("ready").length >= 2, "ready on Antigravity", 180_000);

    const shown = answers().length;
    t.emit([{ cid: "m2", frame: { t: "user_message", id: "m2", text: "What codeword did I give you earlier? Answer with the codeword, then which model you run on, in one line." } }]);
    await waitFor(() => idle() >= 2, "the Gemini turn", 240_000);
    const onGemini = answers().slice(shown).join(" ");
    console.log(
      "Antigravity init:",
      JSON.stringify(
        inits()
          .slice(before)
          .map((i) => ({ model: i.model, session: i.session_id })),
      ),
    );
    console.log("Gemini answered:", onGemini);
    console.log(
      "bridge log:",
      logs
        .filter((l) => /agent started|antigravity|session/i.test(l))
        .slice(-12)
        .join("\n"),
    );
    expect(inits().slice(before)[0]?.model ?? "").toMatch(/gemini/i);
    expect(inits().slice(before)[0]?.session_id).not.toBe(inits()[0]?.session_id);
    expect(onGemini.toLowerCase()).toContain("heron-42");
  }, 600_000);
});

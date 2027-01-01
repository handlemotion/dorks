import { exec, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, chmodSync, constants, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeAll, describe, expect, it } from "vite-plus/test";
import { antigravitySkillsJson, ensureAgy, lightAgyModel } from "../src/antigravity";
import { Bridge } from "../src/bridge";
import { loadConfig } from "../src/config";
import { makeLogger, Redactor } from "../src/redact";
import { createNormalizer } from "@dorks/core/normalize";
import { SessionNormalizer, type FinalAnswer } from "../src/s2/normalize";
import { builtCli, FakeTransport, makeRemote, tmp, waitFor } from "./helpers";

const fake = fileURLToPath(new URL("./fixtures/fake-agy.mjs", import.meta.url));
let cli: string;
beforeAll(() => {
  cli = builtCli();
  chmodSync(fake, 0o755);
});
const cleanup: Bridge[] = [];
afterEach(async () => {
  for (const bridge of cleanup.splice(0)) await bridge.stop(500);
});

const TOKEN = '{"refresh_token":"agy-subscription-secret"}';

async function setup(env: Record<string, string> = {}, resumeSessionId: string | null = null, extra: Record<string, unknown> = {}) {
  const home = tmp("agy-home-");
  const bin = tmp("agy-bin-");
  symlinkSync(fake, join(bin, "agy"));
  const remote = makeRemote();
  const report = join(tmp("agy-report-"), "report.jsonl");
  const host: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    HOME: home,
    DORK_ID: "agy_dork",
    DORKS_WORKER_URL: "https://worker.example.com",
    BRIDGE_SECRET: "c".repeat(64),
    DORKS_STATE_DIR: tmp("agy-state-"),
    DORKS_SOCK_DIR: tmp("agy-sock-"),
    DORKS_WORKDIR: tmp("agy-work-"),
    DORKS_GIT_BASE_URL: remote.baseUrl,
    DORKS_BATCH_MS: "5",
    DELTA_BATCH_MS: "10",
    HEARTBEAT_MS: "60000",
  };
  const redactor = new Redactor();
  redactor.add(host.BRIDGE_SECRET);
  const normalizer = new SessionNormalizer();
  const transport = new (class extends FakeTransport {
    onFinalAnswer(cb: (answer: FinalAnswer) => void) {
      this.pushImpl = async (frames) => {
        for (const frame of frames) {
          if (frame.t !== "event") continue;
          const { final } = normalizer.line(frame.raw);
          if (final) cb(final);
        }
      };
    }
  })();
  transport.configureFrame = {
    t: "configure",
    provider: "antigravity",
    model: "gemini-4-neon-high",
    env: { FAKE_AGY_REPORT: report, ANTIGRAVITY_OAUTH_TOKEN: Buffer.from(TOKEN).toString("base64"), ...env },
    ghToken: "ghs_unitTestInstallationToken",
    repo: { fullName: "acme/demo", branch: "agent/agy" },
    resumeSessionId,
    ...extra,
  };
  const logs: string[] = [];
  const bridge = new Bridge({ cfg: loadConfig(host), transport, log: makeLogger("test", redactor, (s) => logs.push(s)), redactor, baseEnv: host, selfCommand: [process.execPath, cli] });
  cleanup.push(bridge);
  await bridge.start();
  transport.emit([{ cid: "cfg1", frame: { t: "fetch_configure" } }]);
  // The fake agent may be writing a line as this reads the file: a partial (or empty) line is skipped, the next poll sees it whole.
  const reports = () =>
    existsSync(report)
      ? readFileSync(report, "utf8")
          .split("\n")
          .flatMap((l) => {
            try {
              return [JSON.parse(l)];
            } catch {
              return [];
            }
          })
      : [];
  /** The ACP server's starts (not `agy models` or the title's `agy -p`). */
  const sessions = () => reports().filter((r) => r.args?.[0] === "acp");
  return { bridge, transport, home, reports, sessions, logs };
}

const results = (t: FakeTransport) => t.events().filter((e) => (e.raw as { type?: string }).type === "result");

describe("Antigravity (agy) over its ACP server", () => {
  it("signs in from the token file, wires MCP and guidance, picks the model and streams a turn in the transcript shape", async () => {
    const s = await setup({}, null, { nameFrom: "fix tests" });
    await waitFor(() => s.transport.of("ready")[0], "agy ready");
    await waitFor(() => s.transport.of("agent_models")[0], "agy models");
    expect(s.transport.of("agent_models")[0].models.map((m: { model: string }) => m.model)).toEqual(["gemini-4-neon-high", "gemini-3.8-flash-medium"]);
    s.transport.emit([{ cid: "m1", frame: { t: "user_message", id: "m1", text: "fix tests" } }]);
    await waitFor(() => results(s.transport)[0], "agy turn");
    await s.bridge.outbox.drained();

    const start = s.sessions()[0];
    expect(start.token).toBe(TOKEN); // decoded into the file agy reads without a keyring
    expect(start.envKeys).not.toContain("ANTIGRAVITY_OAUTH_TOKEN");
    expect(start.envKeys).not.toContain("BRIDGE_SECRET");
    expect(start.args).toEqual(["acp", "--dangerously-skip-permissions"]);
    expect(start.mcp.mcpServers.dorks.args).toEqual([cli, "dorks", "mcp"]);
    expect(start.rule).toMatch(/^---\ntrigger: always_on\n---/);
    // The slow-check guard, as agy runs it: the hook's own command line, against this bridge.
    const hooks = JSON.parse(readFileSync(join(s.home, ".gemini", "config", "hooks.json"), "utf8"));
    expect(hooks.dorks.PreToolUse[0].matcher).toBe("run_command");
    const work = tmp("agy-mono-");
    writeFileSync(join(work, "package.json"), JSON.stringify({ workspaces: ["a"], scripts: { test: "npm test --workspaces" } }));
    execFileSync("git", ["init", "-q"], { cwd: work });
    const verdict = await promisify(exec)(
      `echo '${JSON.stringify({ toolCall: { name: "run_command", args: { CommandLine: "npm test", Cwd: work } } })}' | ${hooks.dorks.PreToolUse[0].hooks[0].command}`,
    );
    expect(JSON.parse(verdict.stdout)).toMatchObject({ decision: "deny", reason: expect.stringContaining("every package") });
    // The session's model by its slug (the thinking level in it), as the session lists them.
    expect(
      s
        .reports()
        .filter((r) => r.method === "session/set_model")
        .map((r) => r.params.modelId),
    ).toEqual(["gemini-4-neon-high"]);
    expect(s.sessions()).toHaveLength(1); // the model list came with the session: no `agy models` beside it
    // The title turn beside it runs on the lightest model listed, at its lowest level, not the dork's own (usage limits).
    const side = await waitFor(() => s.reports().find((r) => r.args?.[0] === "-p"), "the title's agy -p");
    expect(side.args[side.args.indexOf("--model") + 1]).toBe("gemini-3.8-flash-medium");
    // The first turn of a fresh session carries the autonomy briefing, like Claude's SessionStart hook.
    expect(s.reports().find((r) => r.prompt)?.prompt).toMatch(/<system-reminder>[\s\S]*fix tests$/);
    expect(
      s.transport
        .of("agent_commands")
        .at(-1)
        ?.commands.map((c: { name: string }) => c.name),
    ).toEqual(["review"]);

    const normalize = createNormalizer();
    const raws = s.transport.events().map((e) => e.raw);
    const bodies = raws.flatMap((raw) => normalize(raw)).flatMap((n) => (n.kind === "event" ? [n.body] : []));
    const types = bodies.map((b) => b.type);
    expect(types).toEqual(expect.arrayContaining(["assistant_delta", "assistant_message", "tool_use", "tool_result", "turn_complete"]));
    // A call agy announced before its input shows once, with it.
    expect(bodies.filter((b) => b.type === "tool_use").map((b) => (b as { summary: string }).summary)).toEqual(["echo hi"]);
    expect(JSON.stringify(raws)).toContain("Done: fix tests");
    // What the prompt's reply says it spent: sent as the turn's total so far, and kept on its result.
    const spent = { input: 120, output: 40, cacheRead: 500, cacheWrite: 0 };
    expect(bodies.find((b) => b.type === "turn_usage")).toEqual({ type: "turn_usage", usage: spent });
    expect(bodies.find((b) => b.type === "turn_complete")).toMatchObject({ usage: spent });
    expect(s.logs.join(" ")).not.toContain("agy-subscription-secret");
  });

  it("condenses a long final answer even without the verification gate", async () => {
    const s = await setup();
    await waitFor(() => s.transport.of("ready")[0], "ready");
    const text = "Fix the flaky login tests. ".repeat(35).trim();
    s.transport.emit([{ cid: "m1", frame: { t: "user_message", id: "m1", text } }]);
    const rewrite = await waitFor(() => s.transport.of("condensed")[0], "condensed reply");
    expect(rewrite.text).toBe("Fix the flaky login tests");
    const normalizer = new SessionNormalizer();
    const final = s.transport
      .events()
      .map((e) => normalizer.line(e.raw).final)
      .find(Boolean);
    expect(final).toEqual({ messageId: rewrite.messageId, text: `Done: ${text}` });
  });

  it("steers a running turn, cancels one with session/cancel and goes on in the same process", async () => {
    const s = await setup({ FAKE_AGY_WAIT: "1" });
    await waitFor(() => s.transport.of("ready")[0], "ready");
    s.transport.emit([{ cid: "m1", frame: { t: "user_message", id: "m1", text: "long task" } }]);
    await waitFor(() => s.reports().some((r) => r.prompt), "turn started");
    s.transport.emit([{ cid: "m2", frame: { t: "user_message", id: "m2", text: "also the docs" } }]);
    await waitFor(() => results(s.transport)[0], "steered turn");
    expect(s.reports().find((r) => r.steer)?.steer).toMatch(/^The user sent this while you were working\.[^\n]+\n\nalso the docs$/);
    expect(results(s.transport)).toHaveLength(1); // one turn, not a second one for the steer

    s.transport.emit([{ cid: "m3", frame: { t: "user_message", id: "m3", text: "long task" } }]);
    await waitFor(() => s.reports().filter((r) => r.prompt).length >= 3, "second turn started");
    s.transport.emit([{ cid: "i1", frame: { t: "interrupt" } }]);
    await waitFor(() => results(s.transport).some((e) => (e.raw as { result?: string }).result === "interrupted"), "interrupted turn");
    expect(s.reports().some((r) => r.method === "session/cancel")).toBe(true);
    s.transport.emit([{ cid: "m4", frame: { t: "user_message", id: "m4", text: "again" } }]);
    await waitFor(() => results(s.transport).filter((e) => !(e.raw as { is_error?: boolean }).is_error).length >= 2, "turn after the interrupt");
    expect(s.sessions()).toHaveLength(1);
    expect(s.transport.of("agent_exited")).toHaveLength(0);
  });

  it("resumes a saved session without a new briefing, and starts a briefed one when agy no longer has it", async () => {
    const saved = await setup({}, "conv_saved");
    await waitFor(() => saved.transport.of("ready")[0], "ready");
    saved.transport.emit([{ cid: "m1", frame: { t: "user_message", id: "m1", text: "next step" } }]);
    await waitFor(() => results(saved.transport)[0], "resumed turn");
    expect(
      saved
        .reports()
        .filter((r) => r.method)
        .map((r) => r.method)[0],
    ).toBe("session/resume");
    expect(saved.reports().find((r) => r.prompt)?.prompt).toBe("next step");

    const gone = await setup({}, "conv_gone");
    await waitFor(() => gone.transport.of("ready")[0], "ready");
    gone.transport.emit([{ cid: "m1", frame: { t: "user_message", id: "m1", text: "next step" } }]);
    await waitFor(() => results(gone.transport)[0], "new turn");
    expect(
      gone
        .reports()
        .filter((r) => ["session/resume", "session/new"].includes(r.method))
        .map((r) => r.method),
    ).toEqual(["session/resume", "session/new"]);
    expect(gone.reports().find((r) => r.prompt)?.prompt).toMatch(/<system-reminder>[\s\S]*next step$/);
  });

  it("says Antigravity is not signed in when agy has no sign-in", async () => {
    const s = await setup({ ANTIGRAVITY_OAUTH_TOKEN: "" });
    await waitFor(() => s.transport.of("codex_issue")[0], "sign-in issue");
    expect(s.transport.of("codex_issue")[0].message).toMatch(/not signed in/);
  });

  it("keeps a steered turn open after agy resolves the superseded prompt and uses the final prompt's stopReason", async () => {
    // Real agy acp resolves prompt #1 immediately with end_turn when prompt #2 steers it, then resolves prompt #2 when the turn ends.
    const s = await setup({ FAKE_AGY_STEER_HANDOFF: "1", FAKE_AGY_STEER_DELAY_MS: "150", FAKE_AGY_STEER_MAX_TOKENS: "1" });
    await waitFor(() => s.transport.of("ready")[0], "ready");
    s.transport.emit([{ cid: "m1", frame: { t: "user_message", id: "m1", text: "long task" } }]);
    await waitFor(() => s.reports().some((r) => r.prompt), "turn started");
    s.transport.emit([{ cid: "m2", frame: { t: "user_message", id: "m2", text: "also finish fast" } }]);
    const res = await waitFor(() => results(s.transport)[0], "steered turn result");
    await s.bridge.outbox.drained();
    expect(results(s.transport)).toHaveLength(1);
    expect(JSON.stringify(s.transport.events().map((e) => e.raw))).toContain("Done: also finish fast");
    // Prompt #2's stopReason (max_tokens) must win over the superseded prompt #1's end_turn handoff.
    expect(res.raw).toMatchObject({ is_error: true, result: "Antigravity ended the turn: max_tokens" });
    expect(res.raw).toMatchObject({ turn_usage: { input: 220, output: 100, cacheRead: 740, cacheWrite: 0 } });
  });

  it("nudges once in the same turn when agy ends empty right after tool calls, and never loops or nudges after message_react", async () => {
    const once = await setup({ FAKE_AGY_EMPTY_AFTER_TOOLS: "once" });
    await waitFor(() => once.transport.of("ready")[0], "ready");
    once.transport.emit([{ cid: "m1", frame: { t: "user_message", id: "m1", text: "share link" } }]);
    await waitFor(() => results(once.transport)[0], "nudged turn");
    await once.bridge.outbox.drained();
    expect(results(once.transport)).toHaveLength(1);
    expect(once.reports().filter((r) => r.prompt)).toHaveLength(2);
    expect(JSON.stringify(once.transport.events().map((e) => e.raw))).toContain("Final after nudge");

    const always = await setup({ FAKE_AGY_EMPTY_AFTER_TOOLS: "always" });
    await waitFor(() => always.transport.of("ready")[0], "ready");
    always.transport.emit([{ cid: "m1", frame: { t: "user_message", id: "m1", text: "share link" } }]);
    await waitFor(() => results(always.transport)[0], "capped nudge turn");
    expect(results(always.transport)).toHaveLength(1);
    expect(always.reports().filter((r) => r.prompt)).toHaveLength(2); // initial + 1 nudge max

    const react = await setup({ FAKE_AGY_EMPTY_AFTER_TOOLS: "react" });
    await waitFor(() => react.transport.of("ready")[0], "ready");
    react.transport.emit([{ cid: "m1", frame: { t: "user_message", id: "m1", text: "pass along" } }]);
    await waitFor(() => results(react.transport)[0], "reacted turn");
    expect(results(react.transport)).toHaveLength(1);
    expect(react.reports().filter((r) => r.prompt)).toHaveLength(1); // no nudge after message_react
  });
});

describe("lightAgyModel", () => {
  it("picks Hydrogen at its lowest thinking level, else a Flash-class model, else none", () => {
    expect(lightAgyModel(["gemini-4-neon-high", "gemini-4-hydrogen-medium", "gemini-4-hydrogen-low", "claude-opus-5-5-thinking"])).toBe("gemini-4-hydrogen-low");
    expect(lightAgyModel(["gemini-4-neon-high", "gemini-3.8-flash-high", "gemini-3.8-flash-medium"])).toBe("gemini-3.8-flash-medium");
    expect(lightAgyModel(["gemini-4-neon-high", "claude-opus-5-5-thinking"])).toBeNull();
    expect(lightAgyModel([])).toBeNull();
  });
});

describe("antigravitySkillsJson", () => {
  it("appends repo .claude/skills paths without duplicating or dropping existing config", () => {
    const existing = { inherits: [{ path: "/shared/skills.json" }], entries: [{ path: "/existing" }] };
    expect(antigravitySkillsJson(existing, ["/existing", "/repo/.claude/skills"])).toEqual({
      inherits: [{ path: "/shared/skills.json" }],
      entries: [{ path: "/existing" }, { path: "/repo/.claude/skills" }],
    });
  });
});

describe("ensureAgy", () => {
  it("finds an existing agy in ~/.local/bin even when PATH is empty", async () => {
    const home = tmp("agy-home-");
    const binDir = join(home, ".local", "bin");
    mkdirSync(binDir, { recursive: true });
    const bin = join(binDir, "agy");
    writeFileSync(bin, "#!/bin/sh\necho ok\n", { mode: 0o755 });
    const logs: string[] = [];
    const found = await ensureAgy(
      { HOME: home, PATH: "" },
      makeLogger("test", new Redactor(), (s) => logs.push(s)),
      {
        fallbackDirs: [binDir],
      },
    );
    expect(found).toBe(bin);
  });

  it("downloads and installs the macOS build into ~/.local/bin/agy when missing", async () => {
    const home = tmp("agy-home-");
    const pkgDir = tmp("agy-pkg-");
    const payload = "#!/bin/sh\necho agy-darwin-arm64\n";
    writeFileSync(join(pkgDir, "antigravity"), payload, { mode: 0o755 });
    const tarPath = join(pkgDir, "cli_mac_arm64.tar.gz");
    execFileSync("tar", ["-czf", tarPath, "-C", pkgDir, "antigravity"]);
    const tarBytes = readFileSync(tarPath);
    const sha512 = createHash("sha512").update(tarBytes).digest("hex");
    const requested: string[] = [];
    const fakeFetch = (async (input: string | URL) => {
      const url = String(input);
      requested.push(url);
      if (url.endsWith("/darwin_arm64.json")) {
        return new Response(JSON.stringify({ version: "1.6.3", url: "https://example.test/cli_mac_arm64.tar.gz", sha512 }), { status: 200 });
      }
      if (url === "https://example.test/cli_mac_arm64.tar.gz") {
        return new Response(tarBytes, { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const logs: string[] = [];
    const installed = await ensureAgy(
      { HOME: home, PATH: "" },
      makeLogger("test", new Redactor(), (s) => logs.push(s)),
      {
        platform: "darwin",
        arch: "arm64",
        uid: 501,
        manifestsUrl: "https://example.test/manifests",
        fetch: fakeFetch,
        fallbackDirs: [join(home, ".local", "bin")],
      },
    );
    expect(installed).toBe(join(home, ".local", "bin", "agy"));
    expect(requested).toEqual(["https://example.test/manifests/darwin_arm64.json", "https://example.test/cli_mac_arm64.tar.gz"]);
    accessSync(installed, constants.X_OK);
    expect(readFileSync(installed, "utf8")).toBe(payload);
  });

  it("rejects checksum mismatch and unsupported platforms", async () => {
    const home = tmp("agy-home-");
    const log = makeLogger("test", new Redactor(), () => {});
    const badFetch = (async (input: string | URL) => {
      const url = String(input);
      if (url.endsWith("/darwin_arm64.json")) {
        return new Response(JSON.stringify({ version: "1.6.3", url: "https://example.test/agy", sha512: "0".repeat(128) }), { status: 200 });
      }
      return new Response("tampered", { status: 200 });
    }) as typeof fetch;

    await expect(
      ensureAgy({ HOME: home, PATH: "" }, log, {
        platform: "darwin",
        arch: "arm64",
        uid: 501,
        manifestsUrl: "https://example.test/manifests",
        fetch: badFetch,
        fallbackDirs: [join(home, ".local", "bin")],
      }),
    ).rejects.toThrow("agy checksum mismatch");

    await expect(
      ensureAgy({ HOME: home, PATH: "" }, log, {
        platform: "win32",
        arch: "x64",
        fallbackDirs: [join(home, ".local", "bin")],
      }),
    ).rejects.toThrow("no agy for win32/x64");
  });
});

import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vite-plus/test";
import { writeHookShim } from "../src/hook-cli";
import { RpcError } from "../src/rpc";
import { builtCli, closeBridges, fakeBridge, runAs, tmp } from "./helpers";

let cli: string;
beforeAll(() => {
  cli = builtCli();
});
afterEach(closeBridges);

const hook = (event: string[], env: NodeJS.ProcessEnv, input: string) => runAs(cli, "dorks", ["hook", ...event], env, [], input);
const STOP_INPUT = { session_id: "s1", hook_event_name: "Stop", stop_hook_active: false, cwd: "/work/acme/demo" };

describe("dorks hook", () => {
  it("sends the hook's JSON input to the matching RPC method and prints the answer as the hook output", async () => {
    const answers = { decision: "block", reason: "push first" };
    const b = await fakeBridge({
      "hook.stop": (p) => (b.calls.push({ method: "hook.stop", params: p }), answers),
      "hook.postToolUse": (p) => (b.calls.push({ method: "hook.postToolUse", params: p }), null),
      "hook.sessionStart": (p) => (b.calls.push({ method: "hook.sessionStart", params: p }), { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: "hello" } }),
    });
    const stop = await hook(["stop"], b.env, JSON.stringify(STOP_INPUT));
    expect(stop).toMatchObject({ code: 0, stderr: "" });
    expect(JSON.parse(stop.stdout)).toEqual(answers);
    expect(stop.stdout.endsWith("\n")).toBe(true);

    const post = { tool_name: "Bash", tool_input: { command: "gh pr create" }, tool_response: { stdout: "u", stderr: "" } };
    expect(await hook(["post-tool-use"], b.env, JSON.stringify(post))).toEqual({ code: 0, stdout: "", stderr: "" }); // null answer: no output

    const start = await hook(["session-start"], b.env, JSON.stringify({ source: "startup" }));
    expect(JSON.parse(start.stdout)).toEqual({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: "hello" } });
    expect(b.calls.map((c) => c.method)).toEqual(["hook.stop", "hook.postToolUse", "hook.sessionStart"]);
    expect(b.calls[0]!.params).toEqual(STOP_INPUT);
    expect(b.calls[1]!.params).toEqual(post);
  });

  it("blocks a Devin shell command before it runs when the bridge denies a push", async () => {
    const b = await fakeBridge({
      "hook.preToolUse": (p) => {
        b.calls.push({ method: "hook.preToolUse", params: p });
        return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "PR already merged" } };
      },
    });
    const input = { tool_name: "exec", tool_input: { command: "git push" }, cwd: "/work/repo" };
    const result = await hook(["pre-tool-use", "devin"], b.env, JSON.stringify(input));
    expect(JSON.parse(result.stdout)).toEqual({ decision: "block", reason: "PR already merged" });
    expect(b.calls[0]?.params).toMatchObject({ ...input, tool_name: "Bash" });
  });

  it("answers Antigravity in its own words: its run_command as a shell command, and allow or deny", async () => {
    const b = await fakeBridge({
      "hook.guard": (p) => {
        b.calls.push({ method: "hook.guard", params: p });
        const { command } = (p as { tool_input: { command: string } }).tool_input;
        return command === "pnpm test" ? { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "too slow" } } : null;
      },
    });
    const run = (CommandLine: string) =>
      hook(["guard", "antigravity"], b.env, JSON.stringify({ hookEventName: "PreToolUse", cwd: "/work", toolCall: { name: "run_command", args: { CommandLine, Cwd: "/work/repo" } } }));
    expect(JSON.parse((await run("pnpm test")).stdout)).toEqual({ decision: "deny", reason: "too slow" });
    expect(await run("ls")).toEqual({ code: 0, stdout: "", stderr: "" }); // no output: agy goes on
    expect(b.calls[0]!.params).toEqual({ tool_name: "Bash", tool_input: { command: "pnpm test" }, cwd: "/work/repo" });
  });

  it("fails open when the bridge is unreachable: exit 0, nothing on stdout or stderr", async () => {
    const gone = { DORKS_SOCK: join(tmp("gone-"), "cred.sock") };
    for (const event of ["stop", "post-tool-use", "session-start"]) expect(await hook([event], gone, JSON.stringify(STOP_INPUT)), event).toEqual({ code: 0, stdout: "", stderr: "" });
  });

  it("fails open outside a dork box (no DORKS_SOCK)", async () => {
    expect(await hook(["stop"], {}, JSON.stringify(STOP_INPUT))).toEqual({ code: 0, stdout: "", stderr: "" });
  });

  it("fails open when the bridge refuses, throws, or answers with something that is not a hook output", async () => {
    for (const handler of [
      () => {
        throw new RpcError("unavailable", "the backend did not answer in time");
      },
      () => {
        throw new Error("boom");
      },
      () => "just a string",
      () => 7,
    ]) {
      const b = await fakeBridge({ "hook.stop": handler });
      expect(await hook(["stop"], b.env, JSON.stringify(STOP_INPUT))).toEqual({ code: 0, stdout: "", stderr: "" });
    }
  });

  it("fails open on input that is not JSON, and never calls the bridge with it", async () => {
    const b = await fakeBridge();
    for (const input of ["", "not json", "{"]) expect(await hook(["stop"], b.env, input), JSON.stringify(input)).toEqual({ code: 0, stdout: "", stderr: "" });
    expect(b.calls).toEqual([]);
  });

  it("fails open on an unknown event or none, without calling the bridge", async () => {
    const b = await fakeBridge();
    expect(await hook(["pre-tool-use"], b.env, "{}")).toEqual({ code: 0, stdout: "", stderr: "" });
    expect(await hook([], b.env, "{}")).toEqual({ code: 0, stdout: "", stderr: "" });
    expect(b.calls).toEqual([]);
  });
});

function runShim(shim: string, args: string[], env: NodeJS.ProcessEnv, input: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [shim, ...args], { env }, (err, stdout, stderr) => {
      resolve({ code: err && typeof err.code === "number" ? err.code : 0, stdout, stderr });
    });
    child.stdin?.end(input);
  });
}

describe("standalone hook shim (dorks-hook.mjs)", () => {
  it("speaks the same RPC protocol and dialects as dorks hook, and fails open on errors", async () => {
    const shim = writeHookShim(tmp("shim-"));
    expect(statSync(shim).mode & 0o777).toBe(0o644);
    const b = await fakeBridge({
      "hook.stop": () => ({ decision: "block", reason: "push first" }),
      "hook.preToolUse": (p) => {
        b.calls.push({ method: "hook.preToolUse", params: p });
        return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "PR already merged" } };
      },
      "hook.guard": (p) => {
        b.calls.push({ method: "hook.guard", params: p });
        return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "too slow" } };
      },
      "hook.postToolUse": () => null,
    });
    const stop = await runShim(shim, ["stop"], b.env, JSON.stringify(STOP_INPUT));
    expect(stop.code).toBe(0);
    expect(JSON.parse(stop.stdout)).toEqual({ decision: "block", reason: "push first" });

    expect(await runShim(shim, ["post-tool-use"], b.env, JSON.stringify({ tool_name: "Read" }))).toEqual({ code: 0, stdout: "", stderr: "" });

    const devin = await runShim(shim, ["pre-tool-use", "devin"], b.env, JSON.stringify({ tool_name: "exec", tool_input: { command: "git push" }, cwd: "/work/repo" }));
    expect(JSON.parse(devin.stdout)).toEqual({ decision: "block", reason: "PR already merged" });

    const agy = await runShim(shim, ["guard", "antigravity"], b.env, JSON.stringify({ cwd: "/work", toolCall: { name: "run_command", args: { CommandLine: "pnpm test", Cwd: "/work/repo" } } }));
    expect(JSON.parse(agy.stdout)).toEqual({ decision: "deny", reason: "too slow" });

    // Fail-open without socket or with bad input
    expect(await runShim(shim, ["stop"], {}, JSON.stringify(STOP_INPUT))).toEqual({ code: 0, stdout: "", stderr: "" });
    expect(await runShim(shim, ["stop"], b.env, "not json")).toEqual({ code: 0, stdout: "", stderr: "" });
  });
});

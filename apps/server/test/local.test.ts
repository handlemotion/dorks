import { mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { AppFail } from "../src/app";
import { readText, remoteLocal, runCommand, setLocalAccess, waitRemoteLocal } from "../src/services/local";
import { localAlwaysAllow, updateSettings } from "../src/services/settings";
import { harness } from "./harness";

// Local access (docs/local-access.md): nothing runs on the owner's computer unless the cloud says the session was allowed, or Always
// allow is on, and nothing runs at all while Agents can ask is off.

/** Running, not merely an unreaped zombie (a container's init may never reap it). */
function alive(pid: number) {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    return readFileSync(`/proc/${pid}/stat`, "utf8").split(" ")[2] !== "Z";
  } catch {
    return true; // no /proc (macOS): kill(0) answered, so it runs
  }
}

const code = (f: () => unknown) => {
  try {
    f();
  } catch (e) {
    return e instanceof AppFail ? e.error.code : "thrown";
  }
  return "ok";
};

describe("a cloud session's request", () => {
  it("runs only when the session was allowed or Always allow is on, and never while access is off", async () => {
    const h = harness();
    const ask = { kind: "run", command: "echo hi", cwd: "/", reason: "check" };
    expect(remoteLocal(h.app, ask)).toEqual({ status: "ask" });
    const run = remoteLocal(h.app, { ...ask, allowed: true });
    expect(run).toMatchObject({ status: "running", via: "session" });
    let out = await waitRemoteLocal(h.app, (run as { runId: string }).runId, 0);
    for (let i = 0; i < 200 && out.status === "running"; i++) {
      await new Promise((r) => setTimeout(r, 20));
      out = await waitRemoteLocal(h.app, out.runId, 0);
    }
    expect(out).toMatchObject({ status: "done", exitCode: 0, output: "hi\n" });

    // Always allow, answered in a cloud chat: the setting turns on, and later sessions run without asking.
    expect(remoteLocal(h.app, { ...ask, always: true })).toMatchObject({ status: "running", via: "always" });
    expect(localAlwaysAllow(h.app)).toBe(true);
    expect(remoteLocal(h.app, ask)).toMatchObject({ status: "running", via: "always" });
    updateSettings(h.app, { localAlwaysAllow: false });
    expect(remoteLocal(h.app, ask)).toEqual({ status: "ask" });

    // Turned off: Always allow ends with it, and nothing runs, allowed or not.
    updateSettings(h.app, { localAlwaysAllow: true });
    setLocalAccess(h.app, false);
    expect(localAlwaysAllow(h.app)).toBe(false);
    expect(code(() => remoteLocal(h.app, { ...ask, allowed: true }))).toBe("forbidden");
    await expect(waitRemoteLocal(h.app, "no-such-run", 0)).rejects.toBeInstanceOf(AppFail);
  });

  it("checks what it is asked", () => {
    const h = harness();
    expect(code(() => remoteLocal(h.app, { kind: "delete", reason: "x", allowed: true }))).toBe("invalid");
    expect(code(() => remoteLocal(h.app, { kind: "run", command: "ls", cwd: "relative/dir", reason: "x", allowed: true }))).toBe("invalid");
    expect(code(() => remoteLocal(h.app, { kind: "run", command: "ls", reason: "x", timeoutSeconds: 601, allowed: true }))).toBe("invalid");
  });
});

describe("running a command on the owner's computer", () => {
  it("runs in the folder, without the server's own variables", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "dorks-local-"))); // macOS: /var is /private/var, and `pwd` prints the latter
    const out = await runCommand('echo "hi from $PWD"; echo "token=${DORKS_OWNER_TOKEN:-none}"', dir, 10_000, { ...process.env, DORKS_OWNER_TOKEN: "must-not-leak" });
    expect(out).toMatchObject({ ok: true, exitCode: 0 });
    expect(out.output).toContain(`hi from ${dir}`);
    expect(out.output).toContain("token=none");
  });

  it("stops a command at its time limit", async () => {
    // A login shell can take over a second to start on a loaded CI runner, before `echo started` ever runs: give it 5 s, still
    // far short of the sleep, so the command is stopped by the limit with its first output kept.
    const out = await runCommand("echo started; sleep 30", "/", 5_000);
    expect(out.ok).toBe(false);
    expect(out.error).toContain("time limit");
    expect(out.output).toContain("started");
  });

  it("ends what a command left running in the background once it returns", async () => {
    const out = await runCommand("sleep 30 >/dev/null 2>&1 & echo $!", "/", 10_000);
    expect(out.ok).toBe(true);
    const pid = Number(out.output!.trim());
    await new Promise((res) => setTimeout(res, 100));
    expect(alive(pid)).toBe(false);
  });
});

describe("reading a file on the owner's computer", () => {
  it("reads text files, never a binary, and never Dorks' own data, not even through a symlink", () => {
    const root = mkdtempSync(join(tmpdir(), "dorks-read-"));
    const data = join(root, "data");
    mkdirSync(data);
    writeFileSync(join(data, "secrets.json"), "{}");
    mkdirSync(join(root, "logs"));
    writeFileSync(join(root, "logs", "a.log"), "line a\n");
    symlinkSync(join(data, "secrets.json"), join(root, "logs", "link.log"));
    writeFileSync(join(root, "logs", "bin.dat"), Buffer.from([1, 0, 2]));
    const h = harness({ config: { dataDir: data } });

    expect(readText(h.app, join(root, "logs", "a.log"))).toMatchObject({ ok: true, output: "line a\n" });
    expect(readText(h.app, join(root, "logs", "bin.dat"))).toMatchObject({ ok: false, output: null });
    for (const path of [join(data, "secrets.json"), join(root, "logs", "link.log")]) expect(readText(h.app, path)).toMatchObject({ ok: false, output: null });
  });
});

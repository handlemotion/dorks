import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { DevinAgent } from "../src/devin";
import { Redactor } from "../src/redact";

it("delivers multiple steers before Devin replies and runs the done gate once", async () => {
  const dir = mkdtempSync(join(tmpdir(), "devin-acp-test-"));
  const fixture = readFileSync(new URL("./fixtures/fake-devin.mjs", import.meta.url), "utf8");
  writeFileSync(join(dir, "devin"), `#!${process.execPath}\n${fixture}`, { mode: 0o755 });
  let ready!: () => void;
  let rejectReady!: (error: Error) => void;
  const opened = new Promise<void>((resolve, reject) => {
    ready = resolve;
    rejectReady = reject;
  });
  const finished: string[] = [];
  const agent = new DevinAgent({
    cwd: dir,
    env: { HOME: dir, PATH: dir, DORKS_SOCK: join(dir, "bridge.sock") },
    runAs: null,
    resumeSessionId: null,
    redactor: new Redactor(),
    log: () => {},
    host: {
      onRaw: () => {},
      onExit: () => rejectReady(new Error("Devin exited before its ACP session was open")),
      onReady: () => ready(),
      onIssue: () => {},
      control: () => {},
      turnFinished: async (id) => {
        finished.push(id);
        return null;
      },
      onShell: () => {},
      sessionContext: async () => null,
    },
    configure: { t: "configure", provider: "devin", env: {}, repo: null, ghToken: "", resumeSessionId: null },
    bridge: { local: true, stateDir: dir, skillsRoot: null, claudeBin: "claude", claudeExtraArgs: [], permissionMode: "bypassPermissions" },
    self: [process.execPath, "unused"],
    sock: join(dir, "bridge.sock"),
    userMcp: {},
    skillsDir: join(dir, "skills"),
    guidance: [],
    backend: {
      getImage: async () => null,
      codexToken: async () => {
        throw new Error("Unexpected Codex token request");
      },
    },
  });
  try {
    await opened;
    await agent.sendUserMessage("First");
    await agent.sendUserMessage("One correction");
    await agent.sendUserMessage("Another correction");
    expect(await agent.waitIdle(1_000)).toBe(true);
    expect(finished).toEqual(["devin-qa"]);
  } finally {
    await agent.stop(500);
    rmSync(dir, { recursive: true, force: true });
  }
});

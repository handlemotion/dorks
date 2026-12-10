import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vite-plus/test";
import { tmpdir } from "node:os";
import { SecretInputs, type AgentShell } from "../src/inputs";
import { Redactor } from "../src/redact";

// Secure inputs (docs/secure-inputs.md): a reference becomes the value only in what the tool runs, and the value never comes back.

const password = `p@ss w'rd $HOME "x"`;
function setup(shell?: () => AgentShell | null) {
  const values: Record<string, string> = {};
  const net = { down: false };
  const t = {
    input: async (a: Record<string, unknown>) => {
      if (net.down) throw new Error("socket closed");
      return a.action === "values" ? { values } : { requestId: "i1", status: "provided" };
    },
    // The owner allowed a vault item: the Worker made its fields this session's secure inputs.
    vault: async (a: Record<string, unknown>) => {
      if (a.action === "use") values.stripe_login_password = "vault-pa55word";
      return { requestId: "v1", action: a.action, status: "allowed", items: [], refs: ["stripe_login_password"] };
    },
    errorCode: () => undefined,
  };
  const redactor = new Redactor();
  return { values, net, redactor, inputs: new SecretInputs(t, redactor, () => {}, shell) };
}
const updated = (out: unknown) => (out as { hookSpecificOutput: { updatedInput?: Record<string, unknown>; permissionDecision?: string } }).hookSpecificOutput;

describe("secure inputs in the bridge", () => {
  it("fills a Bash command through a shell variable, so any value survives the shell as typed", async () => {
    const s = setup();
    s.values.password = password;
    const out = updated(await s.inputs.preToolUse({ tool_name: "Bash", tool_input: { command: 'printf %s "{{secret:password}}"', description: "{{secret:password}}" } }));
    expect(out.updatedInput!.description).toBe("{{secret:password}}"); // only the command runs with it
    expect(execFileSync("bash", ["-c", out.updatedInput!.command as string], { encoding: "utf8" })).toBe(password);
  });

  it("fills other tools' inputs, leaves the dorks tools alone, and stops a call that names an unknown value", async () => {
    const s = setup();
    s.values.password = password;
    const typed = updated(await s.inputs.preToolUse({ tool_name: "mcp__playwright__browser_type", tool_input: { ref: "e3", text: "{{secret:password}}" } }));
    expect(typed.updatedInput).toEqual({ ref: "e3", text: password });
    expect(await s.inputs.preToolUse({ tool_name: "mcp__dorks__input_request", tool_input: { description: "{{secret:password}}" } })).toBeNull();
    expect(updated(await s.inputs.preToolUse({ tool_name: "Write", tool_input: { content: "{{secret:otp}}" } })).permissionDecision).toBe("deny");
    s.values.otp = "424242"; // the owner answered meanwhile: an unknown name is fetched before it is refused
    expect(updated(await s.inputs.preToolUse({ tool_name: "Write", tool_input: { content: "{{secret:otp}}" } })).updatedInput).toEqual({ content: "424242" });
  });

  it("redacts a value and its encodings from any tool's output, the transcript and logs", async () => {
    const s = setup();
    s.values.password = password;
    await s.inputs.refresh();
    expect(s.inputs.postToolUse({ tool_name: "Read", tool_response: { file: { content: "ok" } } })).toBeNull();
    const response = { stdout: `${password}\n${Buffer.from(password).toString("base64")}\n${encodeURIComponent(password)}\nok`, stderr: "", interrupted: false, isImage: false };
    const out = s.inputs.postToolUse({ tool_name: "Bash", tool_response: response }) as { hookSpecificOutput: { updatedToolOutput: typeof response } };
    expect(out.hookSpecificOutput.updatedToolOutput).toEqual({ ...response, stdout: "[redacted]\n[redacted]\n[redacted]\nok" });
    expect(JSON.stringify(s.inputs.scrubDeep({ message: { content: [{ type: "tool_result", content: `got ${password}` }] } }))).not.toContain("p@ss");
    expect(s.redactor.scrub(password)).toBe("[redacted]");
  });

  it("fetches an allowed vault item's values at once, so the next tool call can use them and its output never shows them", async () => {
    const s = setup();
    await s.inputs.methods.vault!({ action: "use", items: ["stripe_login"], reason: "sign in" });
    const typed = updated(await s.inputs.preToolUse({ tool_name: "mcp__playwright__browser_type", tool_input: { ref: "e3", text: "{{secret:stripe_login_password}}" } }));
    expect(typed.updatedInput).toEqual({ ref: "e3", text: "vault-pa55word" });
    expect(s.inputs.scrub("got vault-pa55word back")).toBe("got [redacted] back");
  });

  it("refuses a vault action it does not know", async () => {
    await expect(Promise.resolve().then(() => setup().inputs.methods.vault!({ action: "reveal" }))).rejects.toThrow(/unknown vault action/);
  });

  it("never fills a reference into a tool whose input goes to a model or a person", async () => {
    const s = setup();
    s.values.password = password;
    for (const tool_name of ["Task", "Agent", "WebFetch", "WebSearch", "TodoWrite"]) {
      const out = updated(await s.inputs.preToolUse({ tool_name, tool_input: { prompt: "log in with {{secret:password}}" } }));
      expect(out.permissionDecision).toBe("deny");
      expect(out.updatedInput).toBeUndefined();
    }
  });

  it("drops a value the backend took back (its vault item was deleted), and keeps hiding it", async () => {
    const s = setup();
    s.values.stripe_password = "rotated-0ut-pw";
    expect(updated(await s.inputs.preToolUse({ tool_name: "Write", tool_input: { content: "{{secret:stripe_password}}" } })).updatedInput).toEqual({ content: "rotated-0ut-pw" });
    delete s.values.stripe_password;
    await s.inputs.refresh();
    expect(updated(await s.inputs.preToolUse({ tool_name: "Write", tool_input: { content: "{{secret:stripe_password}}" } })).permissionDecision).toBe("deny");
    const out = s.inputs.postToolUse({ tool_name: "Bash", tool_response: { stdout: "was rotated-0ut-pw" } }) as { hookSpecificOutput: { updatedToolOutput: { stdout: string } } };
    expect(out.hookSpecificOutput.updatedToolOutput.stdout).toBe("was [redacted]");
  });

  it("fills nothing from values it cannot confirm are still current (the backend is unreachable), and keeps hiding them", async () => {
    const s = setup();
    s.values.deploy_token = "tok-5ecret-xyz";
    expect(updated(await s.inputs.preToolUse({ tool_name: "Write", tool_input: { content: "{{secret:deploy_token}}" } })).updatedInput).toEqual({ content: "tok-5ecret-xyz" });
    s.net.down = true;
    const realNow = Date.now;
    Date.now = () => realNow() + 60_000;
    try {
      const out = updated(await s.inputs.preToolUse({ tool_name: "Write", tool_input: { content: "{{secret:deploy_token}}" } }));
      expect(out.permissionDecision).toBe("deny");
      expect(out.updatedInput).toBeUndefined();
    } finally {
      Date.now = realNow;
    }
    const scrubbed = s.inputs.postToolUse({ tool_name: "Bash", tool_response: { stdout: "tok-5ecret-xyz" } }) as { hookSpecificOutput: { updatedToolOutput: { stdout: string } } };
    expect(scrubbed.hookSpecificOutput.updatedToolOutput.stdout).toBe("[redacted]");
  });

  it("fills a dorks tool's stored values (self_connection) on request, and refuses a name the user has not given", async () => {
    const s = setup();
    s.values.linear_key = "lin_api_123456";
    const headers = { Authorization: `Bearer ${"{{"}secret:linear_key}}` };
    expect(await s.inputs.fillRefs(headers)).toEqual({ Authorization: "Bearer lin_api_123456" });
    expect(await s.inputs.fillRefs(undefined)).toBeUndefined();
    await expect(s.inputs.fillRefs({ TOKEN: `${"{{"}secret:nope}}` })).rejects.toThrow(/has not given a value/);
  });

  it("hides a login as a Basic auth header and a card number with or without its spaces", async () => {
    const s = setup();
    s.values.acme_username = "ops@acme.io";
    s.values.acme_password = "hunter2!x";
    s.values.visa_number = "4242 4242 4242 4242";
    await s.inputs.refresh();
    const basic = Buffer.from("ops@acme.io:hunter2!x").toString("base64");
    const stdout = `Authorization: Basic ${basic}\ncard 4242424242424242 / 4242-4242-4242-4242`;
    const out = s.inputs.postToolUse({ tool_name: "Bash", tool_response: { stdout } }) as { hookSpecificOutput: { updatedToolOutput: { stdout: string } } };
    expect(out.hookSpecificOutput.updatedToolOutput.stdout).toBe("Authorization: Basic [redacted]\ncard [redacted] / [redacted]");
  });
});

// secret_run (Codex, OpenCode): no hook fills their own tools, so the bridge runs the command itself.
describe("secret.run", () => {
  const shell = () => ({ cwd: tmpdir(), env: { PATH: process.env.PATH }, runAs: null });
  type Run = { exitCode: number | null; timedOut: boolean; stdout: string; stderr: string; truncated: boolean };
  const run = (s: ReturnType<typeof setup>, params: object) => s.inputs.methods["secret.run"]!(params) as Promise<Run>;

  it("fills a reference through the child's environment, never its command line, and scrubs what it prints", async () => {
    const s = setup(shell);
    s.values.password = password;
    const r = await run(s, { command: 'printf "%s\\n" "{{secret:password}}"; printf %s "{{secret:password}}" | base64; tr "\\0" " " < /proc/$$/cmdline' });
    expect(r.exitCode).toBe(0);
    const [shown, encoded, ...rest] = r.stdout.split("\n");
    const cmdline = rest.join("\n");
    expect([shown, encoded]).toEqual(["[redacted]", "[redacted]"]);
    expect(cmdline).toContain("DORKS_SECRET_password");
    expect(cmdline).not.toContain("[redacted]");
  });

  it("refuses a name the user has not given, and a call before the agent runs", async () => {
    const s = setup(shell);
    await expect(Promise.resolve().then(() => run(s, { command: "echo {{secret:nope}}" }))).rejects.toThrow(/has not given a value/);
    await expect(Promise.resolve().then(() => run(setup(), { command: "echo hi" }))).rejects.toThrow(/not running yet/);
  });

  it("stops a command that runs past its time", async () => {
    const r = await run(setup(shell), { command: "sleep 5", timeoutMs: 1_000 });
    expect(r.timedOut).toBe(true);
  });
});

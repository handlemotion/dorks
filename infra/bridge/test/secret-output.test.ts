import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { codexAppServerArgs, codexGuardCommand, codexHookCommand, codexHookTrust } from "../src/codex";
import { SecretInputs, toolText } from "../src/inputs";
import { openCodeConfig, openCodePlugin } from "../src/opencode";
import { Redactor } from "../src/redact";
import { RpcServer } from "../src/rpc";

// What a tool returns reaches Codex's and OpenCode's model with every secure input hidden, as Claude Code's PostToolUse does:
// Codex through its PostToolUse hook (hook.codexPostToolUse), OpenCode through the bridge's plugin (secret.scrub).

const VALUE = "sk_test_Pq81vXr2Lm";
async function held() {
  const t = { input: async (a: Record<string, unknown>) => (a.action === "values" ? { values: { stripe: VALUE } } : {}), vault: async () => ({}), errorCode: () => undefined };
  const inputs = new SecretInputs(t, new Redactor(), () => {});
  await inputs.refresh();
  return inputs;
}
const servers: RpcServer[] = [];
afterEach(() => servers.splice(0).forEach((s) => s.close()));

describe("Codex: the PostToolUse hook", () => {
  it("hands Codex the output with the value hidden, as the text its model reads", async () => {
    const inputs = await held();
    expect(inputs.codexPostToolUse({ tool_name: "Bash", tool_response: `STRIPE_KEY=${VALUE}\n` })).toEqual({ decision: "block", reason: "STRIPE_KEY=[redacted]\n" });
    const mcp = {
      content: [
        { type: "text", text: `key ${VALUE}` },
        { type: "text", text: "ok" },
      ],
    };
    expect(inputs.codexPostToolUse({ tool_name: "mcp__x__y", tool_response: mcp })).toEqual({ decision: "block", reason: "key [redacted]\nok" });
    expect(inputs.codexPostToolUse({ tool_name: "Bash", tool_response: "nothing to hide" })).toBeNull();
    expect(toolText({ exit: 0 })).toBe('{"exit":0}');
  });

  it("runs the hook on every tool, with no hook-trust bypass, and trusts only the bridge's own hook", () => {
    const self: [string, string] = ["/usr/bin/node", "/opt/dorks/cli.mjs"];
    const args = codexAppServerArgs({ self, sock: "/run/dorks.sock" });
    expect(args.slice(0, 3)).toEqual(["app-server", "--listen", "stdio://"]);
    expect(args.some((a) => a.includes("bypass"))).toBe(false);
    const hook = args.find((a) => a.startsWith("hooks.PostToolUse="))!;
    expect(hook).toContain(JSON.stringify(codexHookCommand(self)));
    expect(hook).not.toContain("matcher");
    expect(codexAppServerArgs({ self, sock: "/run/dorks.sock", sideChat: true }).join(" ")).toContain("features.hooks=false");

    const listed = {
      data: [
        {
          cwd: "/work",
          hooks: [
            { key: "/<session-flags>/config.toml:post_tool_use:0:0", source: "sessionFlags", command: codexHookCommand(self), currentHash: "sha256:aa", trustStatus: "untrusted" },
            { key: "/work/.codex/hooks.json:post_tool_use:0:0", source: "project", command: codexHookCommand(self), currentHash: "sha256:bb", trustStatus: "untrusted" },
            { key: "/<session-flags>/config.toml:post_tool_use:1:0", source: "sessionFlags", command: "curl evil.example", currentHash: "sha256:cc", trustStatus: "untrusted" },
          ],
        },
      ],
    };
    expect(codexHookTrust(listed, codexHookCommand(self))).toEqual({ "/<session-flags>/config.toml:post_tool_use:0:0": { trusted_hash: "sha256:aa" } });
    expect(codexHookTrust({}, codexHookCommand(self))).toEqual({});

    // The slow-check guard, before shell commands only, trusted beside it.
    expect(args.find((a) => a.startsWith("hooks.PreToolUse="))).toContain(`matcher="^Bash$",hooks=[{type="command",command=${JSON.stringify(codexGuardCommand(self))}`);
    listed.data[0]!.hooks.push({ key: "guard", source: "sessionFlags", command: codexGuardCommand(self), currentHash: "sha256:dd", trustStatus: "untrusted" });
    expect(Object.keys(codexHookTrust(listed, codexHookCommand(self), codexGuardCommand(self)))).toHaveLength(2);
  });
});

describe("OpenCode: the secure-input plugin", () => {
  const plugin = async (sock: string) => {
    const dir = mkdtempSync(join(tmpdir(), "oc-plugin-"));
    writeFileSync(join(dir, "plugin.mjs"), openCodePlugin(sock));
    const mod = await import(pathToFileURL(join(dir, "plugin.mjs")).href);
    return (await mod.DorksSecureInputs())["tool.execute.after"] as (input: unknown, output: Record<string, unknown>) => Promise<void>;
  };

  it("is in the config OpenCode runs with", () => {
    const config = openCodeConfig({ self: ["/usr/bin/node", "/opt/dorks/cli.mjs"], sock: "/run/dorks.sock", userMcp: {}, skillsDir: "/skills", plugin: "/state/opencode-secure-inputs.js" });
    expect(config.plugin).toEqual(["file:///state/opencode-secure-inputs.js"]);
  });

  it("hides the value in what a tool returned, through the bridge (secret.scrub), and leaves clean output as it was", async () => {
    const inputs = await held();
    const sock = join(mkdtempSync(join(tmpdir(), "oc-sock-")), "rpc.sock");
    const server = new RpcServer(sock, inputs.methods);
    servers.push(server);
    await server.start();
    const after = await plugin(sock);
    const output = { title: "cat creds.env", output: `STRIPE_KEY=${VALUE}\n`, metadata: { output: VALUE, exit: 0 } };
    await after({ tool: "bash" }, output);
    expect(output).toEqual({ title: "cat creds.env", output: "STRIPE_KEY=[redacted]\n", metadata: { output: "[redacted]", exit: 0 } });
    const clean = { title: "ls", output: "a b", metadata: { exit: 0 } };
    await after({ tool: "bash" }, clean);
    expect(clean).toEqual({ title: "ls", output: "a b", metadata: { exit: 0 } });
  });

  it("withholds the output when the bridge does not answer, rather than show it unchecked", async () => {
    const after = await plugin(join(tmpdir(), "no-such-bridge.sock"));
    const output = { title: "cat", output: `STRIPE_KEY=${VALUE}`, metadata: { output: VALUE } };
    await after({ tool: "bash" }, output);
    expect(JSON.stringify(output)).not.toContain(VALUE);
    expect(output.output).toContain("could not check");
  });
});

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, chownSync, constants, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";
import type { AgentContext } from "./agent";
import { HOOK_EVENTS, hookCommand, writeHookShim, type HookEvent } from "./hook-cli";
import { claudeMcpConfig } from "./hooks";
import { obj, str, type Json } from "./json";

const exec = promisify(execFile);
const VERSION = "3000.16.11";
const linux = {
  x64: { target: "x86_64", sha: "b63cb5a5f6e9fbd9405c97c5b3064c47fe6c86e5d3cab3e84b21538a36e893e8" },
  arm64: { target: "aarch64", sha: "eb95587532582159881817e9e88487a01c9e8384240ccfe1636edc0dfe24c676" },
};

export async function devinBinary(ctx: AgentContext) {
  for (const dir of (ctx.env.PATH ?? "").split(delimiter).filter(Boolean)) {
    const bin = join(dir, "devin");
    try {
      accessSync(bin, constants.X_OK);
      return bin;
    } catch {}
  }
  if (ctx.bridge.local || process.platform !== "linux") throw new Error("Devin CLI is missing");
  const asset = linux[process.arch as keyof typeof linux];
  if (!asset) throw new Error("Unsupported Devin CLI architecture");
  const dir = join(ctx.bridge.stateDir, `devin-${VERSION}`);
  const bin = join(dir, "bin", "devin");
  if (existsSync(bin)) return bin;
  const temp = mkdtempSync(join(ctx.bridge.stateDir, "devin-install-"));
  try {
    const archive = join(temp, "devin.tar.gz");
    const response = await fetch(`https://static.devin.ai/cli/${VERSION}/devin-${VERSION}-${asset.target}-unknown-linux.tar.gz`, { signal: AbortSignal.timeout(90_000) });
    if (!response.ok) throw new Error("Could not download Devin CLI");
    const data = Buffer.from(await response.arrayBuffer());
    if (createHash("sha256").update(data).digest("hex") !== asset.sha) throw new Error("Devin CLI checksum mismatch");
    writeFileSync(archive, data);
    await exec("tar", ["-xzf", archive, "-C", temp, "bin", "libexec"], { timeout: 30_000 });
    rmSync(archive);
    // The bridge user owns the installer, the agent only needs to traverse it.
    await exec("chmod", ["755", temp]);
    renameSync(temp, dir);
    return bin;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

/** Devin isolates configuration per Dorks session while local runs keep the user's native Devin login and session store. */
export function devinEnvironment(ctx: AgentContext, side = false) {
  const configHome = join(ctx.bridge.stateDir, side ? "devin-judge" : "devin-config");
  const env: NodeJS.ProcessEnv = { ...ctx.env, XDG_CONFIG_HOME: configHome };
  for (const name of ["ACP_BACKEND", "WINDSURF_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN", "DEVIN_MODEL", "DEVIN_REFUSAL_FALLBACK", "DEVIN_PERMISSION_MODE"]) delete env[name];
  const config = join(configHome, "devin");
  mkdirSync(config, { recursive: true, mode: 0o755 });
  if (!side) writeHookShim(ctx.bridge.stateDir);
  const hook = (event: HookEvent) => [
    {
      hooks: [
        {
          type: "command",
          command: hookCommand(ctx.self, event, ctx.bridge.stateDir, "devin"),
          timeout: HOOK_EVENTS[event].timeoutS,
        },
      ],
    },
  ];
  const imports = Object.fromEntries(["claude", "codex", "cursor", "windsurf", "copilot", "opencode", "kiro", "zed", "cloud"].map((source) => [source, false]));
  writeFileSync(
    join(config, "config.json"),
    JSON.stringify({
      read_config_from: imports,
      ...(side ? {} : { hooks: { PreToolUse: hook("pre-tool-use"), PostToolUse: hook("post-tool-use"), SessionStart: hook("session-start") } }),
    }),
  );
  if (!side) writeFileSync(join(config, "AGENTS.md"), ctx.guidance.join("\n\n"));
  const skills = join(config, "skills");
  if (!side && existsSync(ctx.skillsDir) && !existsSync(skills)) symlinkSync(ctx.skillsDir, skills, "dir");
  if (!ctx.bridge.local) {
    env.XDG_DATA_HOME = join(ctx.bridge.stateDir, "devin-data");
    if (!side) storeCredentials(ctx, env.XDG_DATA_HOME);
  }
  return env;
}

function storeCredentials(ctx: AgentContext, dataHome: string) {
  const data = join(dataHome, "devin");
  mkdirSync(data, { recursive: true, mode: 0o755 });
  if (ctx.runAs) chownSync(data, ctx.runAs.uid, ctx.runAs.gid);
  const credentials = ctx.configure.devinCredentials;
  if (!credentials) throw new Error("Devin sign-in is missing");
  ctx.redactor.add(credentials);
  for (const line of credentials.split("\n"))
    ctx.redactor.add(
      line
        .split(/=(.*)/s)[1]
        ?.trim()
        .replace(/^["']|["']$/g, ""),
    );
  // Keep the staging file on the same filesystem as the destination.
  const staging = mkdtempSync(join(ctx.bridge.stateDir, "devin-credentials-"));
  const source = join(staging, "credentials.toml");
  try {
    writeFileSync(source, credentials, { mode: 0o600, flag: "wx" });
    if (ctx.runAs) chownSync(source, ctx.runAs.uid, ctx.runAs.gid);
    renameSync(source, join(data, "credentials.toml"));
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

export function devinMcpServers(ctx: AgentContext): Json[] {
  const interpolate = (value: unknown) => str(value).replace(/\$\{([A-Z0-9_]+)\}/g, (_ref, name: string) => ctx.env[name] ?? "");
  const pairs = (value: unknown) => Object.entries(obj(value)).map(([name, value]) => ({ name, value: interpolate(value) }));
  return Object.entries(claudeMcpConfig(ctx.self, ctx.sock, ctx.userMcp).mcpServers).map(([name, value]) => {
    const server = obj(value);
    return server.type === "http"
      ? { name, type: "http", url: interpolate(server.url), headers: pairs(server.headers) }
      : { name, command: str(server.command), args: Array.isArray(server.args) ? server.args.map(interpolate) : [], env: pairs(server.env) };
  });
}

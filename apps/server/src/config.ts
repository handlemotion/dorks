import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Config } from "./app";

interface Secrets {
  bridgeSecretKey: string;
  encryptionKey: string;
  ownerToken: string;
}

export function defaultDataDir(env: Record<string, string | undefined>, platform = process.platform): string {
  if (env.DORKS_DATA_DIR) return env.DORKS_DATA_DIR;
  if (platform === "darwin") return join(homedir(), "Library", "Application Support", "Dorks");
  return join(env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "dorks");
}

/** Reads `<dataDir>/secrets.json`, generating any missing key on first run (mode 600). Values are never logged. */
export function loadSecrets(dataDir: string): Secrets {
  const file = join(dataDir, "secrets.json");
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const have: Partial<Secrets> = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  const next: Secrets = {
    bridgeSecretKey: have.bridgeSecretKey || randomBytes(32).toString("hex"),
    encryptionKey: have.encryptionKey || randomBytes(32).toString("base64"),
    ownerToken: have.ownerToken || randomBytes(32).toString("hex"),
  };
  if (JSON.stringify(have) !== JSON.stringify(next)) {
    writeFileSync(file, JSON.stringify(next, null, 2), { mode: 0o600 });
    chmodSync(file, 0o600);
  }
  return next;
}

/** The hosted cloud relay for the iPhone app (docs/mobile.md). */
export const DEFAULT_CLOUD_URL = "https://api.dorks.build";
export const DEFAULT_SITE_URL = "https://dorks.build";

const port = (v: string | undefined, d: number) => {
  if (v === undefined || v === "") return d;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 65535) throw new Error(`invalid port: ${v}`);
  return n;
};

function parseBoxProvider(env: Record<string, string | undefined>): Config["boxProvider"] {
  const boxProvider = (env.BOX_PROVIDER || "boat") as Config["boxProvider"];
  if (boxProvider !== "boat" && boxProvider !== "sim") throw new Error(`unknown BOX_PROVIDER: ${boxProvider}`);
  if (boxProvider === "sim" && !env.SIM_HOST_KEY) throw new Error("SIM_HOST_KEY is required when BOX_PROVIDER=sim");
  return boxProvider;
}

/** The agent CLIs for the sign-ins run on this computer (Antigravity, Codex, Claude), when not found on PATH. */
const agentClis = (env: Record<string, string | undefined>) => ({
  agyBin: env.DORKS_AGY_BIN || undefined,
  codexBin: env.DORKS_CODEX_BIN || undefined,
  claudeBin: env.DORKS_CLAUDE_BIN || undefined,
});

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const dataDir = defaultDataDir(env);
  const secrets = loadSecrets(dataDir);
  const boxProvider = parseBoxProvider(env);
  return {
    dataDir,
    uiPort: port(env.DORKS_UI_PORT, 4747),
    ownerToken: env.DORKS_OWNER_TOKEN || secrets.ownerToken,
    bridgeSecretKey: secrets.bridgeSecretKey,
    encryptionKey: secrets.encryptionKey,
    boxProvider,
    simHostKey: env.SIM_HOST_KEY,
    uiOrigins: (env.DORKS_UI_ORIGINS ?? "tauri://localhost,http://tauri.localhost")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    baseSnapshotId: env.BASE_SNAPSHOT_ID || undefined,
    githubEnvToken: env.GH_TOKEN?.trim() || env.GITHUB_TOKEN?.trim() || undefined,
    boatBin: env.DORKS_BOAT_BIN || undefined,
    ...agentClis(env),
    cloudUrl: env.DORKS_CLOUD_URL ?? DEFAULT_CLOUD_URL,
    cloudJwksUrl: env.DORKS_CLOUD_JWKS_URL || undefined,
    siteUrl: env.DORKS_SITE_URL || DEFAULT_SITE_URL,
    orgId: env.DORKS_ORG_ID?.trim() || undefined,
    desktopCompanion: env.DORKS_DESKTOP_COMPANION === "1",
    localDorks: env.DORKS_LOCAL !== "0",
    // Sandboxes without a paid plan (services/plan.ts): development and the e2e.
    sandboxesWithoutPlan: env.DORKS_SANDBOXES_WITHOUT_PLAN === "1",
    localNodeBin: env.DORKS_NODE_BIN || undefined,
    localGitBaseUrl: env.DORKS_GIT_BASE_URL?.replace(/\/+$/, "") || undefined,
    feedbackRepo: env.DORKS_FEEDBACK_REPO?.trim() || undefined,
  };
}

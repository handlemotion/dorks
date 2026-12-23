import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Config } from "./app";

interface Secrets {
  encryptionKey: string;
  ownerToken: string;
}

export function defaultDataDir(env: Record<string, string | undefined>, platform = process.platform): string {
  if (env.DORKS_DATA_DIR) return env.DORKS_DATA_DIR;
  if (platform === "darwin") return join(homedir(), "Library", "Application Support", "Dorks");
  return join(env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "dorks");
}

/**
 * Reads `<dataDir>/secrets.json`, generating any missing key on first run (mode 600). Keys an older release wrote stay in the file.
 * Values are never logged.
 */
export function loadSecrets(dataDir: string): Secrets {
  const file = join(dataDir, "secrets.json");
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const have: Partial<Secrets> & Record<string, unknown> = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  const next: Secrets & Record<string, unknown> = {
    ...have,
    encryptionKey: have.encryptionKey || randomBytes(32).toString("base64"),
    ownerToken: have.ownerToken || randomBytes(32).toString("hex"),
  };
  if (JSON.stringify(have) !== JSON.stringify(next)) {
    writeFileSync(file, JSON.stringify(next, null, 2), { mode: 0o600 });
    chmodSync(file, 0o600);
  }
  return next;
}

/** Dorks Cloud (the dorks-cloud Worker) and its relay. */
export const DEFAULT_CLOUD_URL = "https://api.dorks.build";
export const DEFAULT_SITE_URL = "https://dorks.build";

const port = (v: string | undefined, d: number) => {
  if (v === undefined || v === "") return d;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 65535) throw new Error(`invalid port: ${v}`);
  return n;
};

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const dataDir = defaultDataDir(env);
  const secrets = loadSecrets(dataDir);
  return {
    dataDir,
    uiPort: port(env.DORKS_UI_PORT, 4747),
    ownerToken: env.DORKS_OWNER_TOKEN || secrets.ownerToken,
    encryptionKey: secrets.encryptionKey,
    uiOrigins: (env.DORKS_UI_ORIGINS ?? "tauri://localhost,http://tauri.localhost,dorks-ui://localhost,http://dorks-ui.localhost,https://dorks.build")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    cloudUrl: env.DORKS_CLOUD_URL ?? DEFAULT_CLOUD_URL,
    cloudJwksUrl: env.DORKS_CLOUD_JWKS_URL || undefined,
    siteUrl: env.DORKS_SITE_URL || DEFAULT_SITE_URL,
    localNodeBin: env.DORKS_NODE_BIN || undefined,
  };
}

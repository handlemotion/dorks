import type { AppError, AppErrorCode } from "@dorks/shared";
import type { Keyring } from "@dorks/core/crypto";
import type { SnapshotAssets } from "./snapshot/assets";
import type { Db } from "./db";
import type { JwksVerifier } from "./lib/jwt";

/**
 * What changed, for the live stream (`GET /api/live`): this computer's settings, its local access switches, its link to the relay
 * or the signed-in account. Published after the transaction commits, never on rollback.
 */
export type Change = { t: "settings" } | { t: "simulator"; udid?: string };

export class Hub {
  private readonly listeners = new Set<(c: Change) => void>();
  on(fn: (c: Change) => void) {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }
  emit(c: Change) {
    for (const l of [...this.listeners]) {
      try {
        l(c);
      } catch (e) {
        console.error("live listener failed", e instanceof Error ? e.message : "unknown");
      }
    }
  }
}

export interface Config {
  dataDir: string;
  uiPort: number;
  ownerToken: string;
  /** base64, 32 bytes. */
  encryptionKey: string;
  uiOrigins: string[];
  /** `DORKS_CLOUD_URL`: Dorks Cloud, which this computer signs in to and links to through the relay; unset or empty turns it off. */
  cloudUrl?: string;
  /** `DORKS_SITE_URL`: the Dorks website, where the browser signs in to Dorks Cloud (docs/mobile.md, "Desktop: Dorks Cloud"). */
  siteUrl?: string;
  /** `DORKS_CLOUD_JWKS_URL`: the cloud's signing keys for identity tokens (docs/cloud.md); default `<cloudUrl>/api/auth/jwks`. */
  cloudJwksUrl?: string;
  /** `DORKS_NODE_BIN`: the Node.js local sessions' bridges run with; else `node` on the owner's login PATH. */
  localNodeBin?: string;
}

export interface App {
  db: Db;
  cfg: Config;
  hub: Hub;
  ring: Keyring;
  now(): number;
  uuid(): string;
  fetch: typeof fetch;
  /** The bridge bundle local sessions' boxes run (services/macBoxes.ts). Tests replace it. */
  snapshotAssets(): Promise<SnapshotAssets>;
  /** Waits; tests replace it so polling loops do not take real time. */
  sleep(ms: number): Promise<void>;
  /** The cloud's JWKS (lib/jwt.ts) for identity tokens; null when no cloud is configured. Tests replace it. */
  jwks(): JwksVerifier | null;
}

export const touch = (app: App, c: Change) => app.db.afterCommit(() => app.hub.emit(c));

/** Thrown by any service function; rolls its transaction back. `error` is safe to show the user. */
export class AppFail extends Error {
  constructor(readonly error: AppError) {
    super(error.message);
    this.name = "AppFail";
  }
}

export function fail(code: AppErrorCode, message: string): never {
  throw new AppFail({ code, message } as AppError);
}

export const OWNER = "owner"; // the one user; additional data in encrypted columns binds to it

import { randomUUID } from "node:crypto";
import { Context, Effect, Layer } from "effect";
import { Hub, type App, type Config } from "./app";
import { keyringFromKey } from "@dorks/core/crypto";
import { remoteJwks, type JwksVerifier } from "./lib/jwt";
import { loadConfig } from "./config";
import { Db } from "./db";
import { AppEnv } from "./http/route";
import { loadAssets, type SnapshotAssets } from "./snapshot/assets";

export interface Overrides {
  db?: Db;
  hub?: Hub;
  now?: () => number;
  fetch?: typeof fetch;
  snapshotAssets?: App["snapshotAssets"];
  sleep?: App["sleep"];
  jwks?: App["jwks"];
}

/** Wires the pieces. Everything a test needs to control (clock, network, database) is an override. */
export function createApp(cfg: Config, o: Overrides = {}): App {
  let assets: Promise<SnapshotAssets> | undefined;
  let jwks: JwksVerifier | null | undefined;
  const cloud = cfg.cloudUrl?.replace(/\/+$/, "") ?? "";
  const jwksUrl = cfg.cloudJwksUrl || (cloud ? `${cloud}/api/auth/jwks` : "");
  const app: App = {
    db: o.db ?? new Db(`${cfg.dataDir}/dorks.db`),
    cfg,
    hub: o.hub ?? new Hub(),
    ring: keyringFromKey(cfg.encryptionKey),
    now: o.now ?? Date.now,
    uuid: () => randomUUID(),
    fetch: o.fetch ?? fetch,
    // Read once per process (about 1 MB); a failed read is tried again on the next request, once the bundle exists.
    snapshotAssets: () =>
      o.snapshotAssets?.() ??
      (assets ??= loadAssets().catch((e) => {
        assets = undefined;
        throw e;
      })),
    sleep: o.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms))),
    jwks: o.jwks ?? (() => (jwks ??= jwksUrl ? remoteJwks(jwksUrl, { issuer: cloud, fetch: app.fetch, now: app.now }) : null)),
  };
  return app;
}

// The app as Layers (main.ts). Acquired in dependency order and released in reverse, so whatever is built on the database (the
// listeners) is gone before the database closes.

export class ServerConfig extends Context.Service<ServerConfig, Config>()("dorks/server/ServerConfig") {
  static readonly layer = Layer.sync(ServerConfig, loadConfig);
}

export class Database extends Context.Service<Database, Db>()("dorks/server/Database") {
  static readonly layer = Layer.effect(
    Database,
    Effect.acquireRelease(
      ServerConfig.use((cfg) => Effect.sync(() => new Db(`${cfg.dataDir}/dorks.db`))),
      (db) => Effect.sync(() => db.close()),
    ),
  );
}

export class LiveHub extends Context.Service<LiveHub, Hub>()("dorks/server/LiveHub") {
  static readonly layer = Layer.sync(LiveHub, () => new Hub());
}

/** The wired app on the config, database and hub layers. */
export const appLayer = Layer.effect(
  AppEnv,
  Effect.gen(function* () {
    return createApp(yield* ServerConfig, { db: yield* Database, hub: yield* LiveHub });
  }),
).pipe(Layer.provideMerge(Layer.mergeAll(Database.layer, LiveHub.layer)), Layer.provideMerge(ServerConfig.layer));

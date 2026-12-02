import type { App, Config } from "../src/app";
import { Db } from "../src/db";
import { createApp } from "../src/server";
import { makeAssets } from "../src/snapshot/assets";

export const NOW = 1_700_000_000_000;

export const testConfig = (over: Partial<Config> = {}): Config => ({
  dataDir: "/nonexistent",
  uiPort: 0,
  ownerToken: "owner-token-for-tests",
  encryptionKey: Buffer.alloc(32, 7).toString("base64"),
  uiOrigins: ["http://localhost:3000"],
  ...over,
});

type Handler = (url: URL, init?: RequestInit) => Response | Promise<Response>;

/** A fake of the network: routes by pathname. Unhandled requests fail the test loudly. */
export function fakeFetch(handler: Handler) {
  const calls: { url: string; method: string; headers: Headers }[] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    calls.push({ url: url.pathname + url.search, method: init?.method ?? "GET", headers: new Headers(init?.headers) });
    return handler(url, init);
  }) as typeof fetch;
  return Object.assign(f, { calls });
}

/** The app on an in-memory database, a fixed clock (`clock.t`) and no real network. */
export function harness(opts: { fetch?: typeof fetch; config?: Partial<Config> } = {}) {
  const clock = { t: NOW };
  const offline = fakeFetch(() => new Response("{}", { status: 404 }));
  const app: App = createApp(testConfig(opts.config), {
    db: new Db(),
    now: () => clock.t,
    fetch: opts.fetch ?? offline,
    snapshotAssets: async () => makeAssets(new TextEncoder().encode("bridge-v1")),
    sleep: async () => {},
  });
  return { app, clock };
}

export type Harness = ReturnType<typeof harness>;

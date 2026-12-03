// The bridge this Worker installs in the Boat boxes it starts (packages/core boat.ts refreshBridge, before the bridge starts on a create
// or a wake). A box otherwise runs the bridge baked into the base snapshot it was made from, which falls behind with every release:
// its session guidance, its MCP tools (pr_merge_request) and its protocol stay those of the snapshot's revision until someone
// prepares a new one. wrangler.jsonc's build command builds infra/bridge from this revision into .bridge/ before dev and deploy.
// A box whose bridge already has this sha256 is started as it is; a new snapshot only saves the upload.
import type { BoatOptions } from "./core";

type Asset = NonNullable<Awaited<ReturnType<NonNullable<BoatOptions["bridge"]>>>>;

let loaded: Promise<Asset | undefined> | undefined;

async function load(): Promise<Asset | undefined> {
  const bytes = new Uint8Array((await import("../../.bridge/dorks-bridge.bin")).default);
  if (!bytes.length) return undefined;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const sha256 = [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { base64: btoa(binary), sha256 };
}

/** This Worker's bridge, read once per isolate. Undefined (start what the box has) when the Worker was built without it. */
export function workerBridge(): Promise<Asset | undefined> {
  loaded ??= load().catch((e) => {
    console.error("bridge asset: not available, boxes keep their own bridge", e instanceof Error ? e.message : e);
    return undefined;
  });
  return loaded;
}

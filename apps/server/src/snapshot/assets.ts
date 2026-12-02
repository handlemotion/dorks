import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

// The bridge bundle (infra/bridge) that local sessions' boxes run (services/macBoxes.ts). The compiled sidecar embeds it
// (./embedded.bun.ts, resolved when `bun build --compile` runs); from source it is read from the repository.

export interface SnapshotAssets {
  bridge: Uint8Array;
  bridgeSha256: string;
}

export function makeAssets(bridge: Uint8Array): SnapshotAssets {
  return { bridge, bridgeSha256: createHash("sha256").update(bridge).digest("hex") };
}

const repoFile = (rel: string) => new URL(`../../../../${rel}`, import.meta.url);

const MISSING = "The bridge bundle is not available. Build it with `pnpm --filter @dorks/bridge build`, or use a release build of the app.";

export async function loadAssets(env: Record<string, string | undefined> = process.env): Promise<SnapshotAssets> {
  // Explicit override (development): a bundle on disk.
  if (env.DORKS_BRIDGE_BUNDLE) return makeAssets(readFileSync(env.DORKS_BRIDGE_BUNDLE));
  if (process.versions.bun) {
    try {
      const embedded = await import("./embedded.bun");
      return makeAssets(embedded.bridge);
    } catch {
      // Not compiled with the bundle (plain `bun run`): fall through to the repository file.
    }
  }
  try {
    return makeAssets(readFileSync(repoFile("infra/bridge/dist/cli.mjs")));
  } catch {
    throw new Error(MISSING);
  }
}

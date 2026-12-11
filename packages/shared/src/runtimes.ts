// Paid runtimes beside Linux sandboxes (docs/mac-workers.md): Mac workers on Namespace macOS VMs, and hosted iOS simulators on Limrun that a
// Linux worker leases. Each is billed per minute by its provider, so Dorks caps what one member can run and shows what it cost.
//
// Who pays (`RuntimeBilling`):
//   byo           the workspace's own Namespace or Limrun account (a key in Settings › Connections), as with Boat. Shipped.
//   dorks-hosted  Dorks' own account, metered per member against minutes a plan includes. Behind a flag (HOSTED_MAC, HOSTED_SIMULATORS)
//                 until a plan sells it; the metering below is the same for both.

export const RUNTIME_KINDS = ["mac", "simulator"] as const;
export type RuntimeKind = (typeof RUNTIME_KINDS)[number];
export type RuntimeBilling = "byo" | "dorks-hosted";

/**
 * List prices, in US dollars a minute, used to show cost (the provider's bill is the truth):
 * - mac: Namespace macOS 6 vCPU / 14 GB, prepaid rate ($0.09 overage), 1-minute minimum (namespace.so/pricing, 2026-12).
 * - simulator: Limrun iOS simulator, included rate on a paid plan ($0.10 overage), per minute (limrun.com/pricing, 2026-12).
 */
export const RUNTIME_USD_PER_MINUTE: Record<RuntimeKind, number> = { mac: 0.06, simulator: 0.08 };

/** A minute count as a provider bills it: at least one, the rest rounded to the nearest minute (Namespace rounds 15 s down). */
export const billedMinutes = (ms: number) => Math.max(1, Math.floor((Math.max(0, ms) / 1000 + 45) / 60));

/** One member's limits for one runtime. */
export interface RuntimeCaps {
  /** At most this many at once (Mac workers awake, simulators leased). */
  concurrent: number;
  /** Minutes in a calendar month (UTC), counted across the member's workspaces. 0: no limit. */
  monthlyMinutes: number;
  /** The longest one may run: a Mac VM's deadline at Namespace, a lease's hard timeout at Limrun. */
  maxMinutes: number;
}

export const DEFAULT_RUNTIME_CAPS: Record<RuntimeKind, RuntimeCaps> = {
  mac: { concurrent: 2, monthlyMinutes: 1200, maxMinutes: 180 },
  simulator: { concurrent: 2, monthlyMinutes: 1200, maxMinutes: 60 },
};

/** `GET /api/usage`'s `runtimes`: the reader's runtime minutes this month and what runs now. */
export interface RuntimeUsageView {
  /** The first instant of the month counted (UTC). */
  since: number;
  kinds: {
    kind: RuntimeKind;
    billing: RuntimeBilling | null;
    minutes: number;
    usd: number;
    caps: RuntimeCaps;
    active: { sessionId: string; title: string | null; startedAt: number; minutes: number; usd: number }[];
  }[];
}

/** A Mac worker's box on its way up, as the app shows it ("Mac · Booting"). */
export const MAC_STAGES = ["requesting", "booting", "installing", "starting"] as const;
export type MacStage = (typeof MAC_STAGES)[number];
export const isMacStage = (v: unknown): v is MacStage => typeof v === "string" && (MAC_STAGES as readonly string[]).includes(v);
export const MAC_STAGE_LABELS: Record<MacStage, string> = { requesting: "Requesting a Mac", booting: "Booting macOS", installing: "Installing tools", starting: "Starting" };

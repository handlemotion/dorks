// Paid runtimes beside Linux sandboxes (docs/mac-workers.md): Mac workers on Namespace macOS VMs, and hosted iOS simulators on Run Cloud that a
// Linux worker leases. Each is billed per minute by its provider, so Dorks caps what one member can run and shows what it cost.
//
// Who pays (`RuntimeBilling`):
//   byo           the workspace's own Namespace or Run Cloud account (a key in Settings › Connections), as with Boat. Shipped.
//   dorks-hosted  Dorks' own account, metered per member against minutes a plan includes. Behind a flag (HOSTED_MAC, HOSTED_SIMULATORS)
//                 until a plan sells it; the metering below is the same for both.

export const RUNTIME_KINDS = ["mac", "simulator"] as const;
export type RuntimeKind = (typeof RUNTIME_KINDS)[number];
export type RuntimeBilling = "byo" | "dorks-hosted";

/**
 * List prices, in US dollars a minute, used to show cost (the provider's bill is the truth):
 * - mac: Namespace macOS 6 vCPU / 14 GB, prepaid rate ($0.09 overage), 1-minute minimum (namespace.so/pricing, 2026-12).
 * - simulator: Run Cloud iOS simulator, $0.02 per active minute (run.cloud/pricing, 2026-12; $15 a month free with a card).
 */
export const RUNTIME_USD_PER_MINUTE: Record<RuntimeKind, number> = { mac: 0.06, simulator: 0.02 };

/** A minute count as a provider bills it: at least one, the rest rounded to the nearest minute (Namespace rounds 15 s down). */
export const billedMinutes = (ms: number) => Math.max(1, Math.floor((Math.max(0, ms) / 1000 + 45) / 60));

/** One member's limits for one runtime. */
export interface RuntimeCaps {
  /** At most this many at once (Mac workers awake, simulators leased). */
  concurrent: number;
  /** Minutes in a calendar month (UTC), counted across the member's workspaces. 0: no limit. */
  monthlyMinutes: number;
  /** The longest one may run: a Mac VM's deadline at Namespace, a lease's hard timeout at Run Cloud. */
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

/**
 * The instance grant a Namespace token needs to run Mac workers (docs/mac-workers.md, "Namespace token"): the Compute calls core
 * namespace.ts makes (create, get, list, destroy, refresh), its command service (exec: without it the VM is made and billed, and its
 * setup is refused), the VNC link (dial_host), plus ssh and wait.
 */
export const NAMESPACE_TOKEN_GRANT = { resource_type: "instance", resource_id: "*", actions: ["create", "get", "list", "destroy", "refresh", "exec", "dial_host", "ssh", "wait"] } as const;

/**
 * The `nsc token create` arguments for a Mac-worker token. `--output token` prints `{"bearer_token": "..."}`, not the bare token
 * (nsc's printTokenJSON): core's parseNamespaceToken reads it. A year is the longest Namespace allows; without --expires_in a token lasts a day.
 */
export function nscTokenCreateArgs(name: string): string[] {
  return ["token", "create", "--name", name, "--expires_in", "365d", "--output", "token", "--grant", JSON.stringify(NAMESPACE_TOKEN_GRANT)];
}

/** The one-line command a member runs to make a Mac-worker token by hand (Settings shows it, the docs repeat it). */
export const nscTokenCreateCommand = (name = "dorks-mac-workers") =>
  `nsc ${nscTokenCreateArgs(name)
    .map((a) => (/^[A-Za-z0-9_.-]+$/.test(a) ? a : `'${a}'`))
    .join(" ")}`;

/** A Mac worker's box on its way up, as the app shows it ("Mac · Booting"). */
export const MAC_STAGES = ["requesting", "booting", "installing", "starting"] as const;
export type MacStage = (typeof MAC_STAGES)[number];
export const isMacStage = (v: unknown): v is MacStage => typeof v === "string" && (MAC_STAGES as readonly string[]).includes(v);
export const MAC_STAGE_LABELS: Record<MacStage, string> = { requesting: "Requesting a Mac", booting: "Booting macOS", installing: "Installing tools", starting: "Starting" };

/**
 * What an organization's plan allows (`GET /v1/orgs/:orgId/entitlements`, the shared contract), computed from its
 * Stripe subscription (the `subscription` table @better-auth/stripe keeps in sync through the webhook). One paid plan, Dorks Teams;
 * Dorks Cloud (sandboxes on Dorks' Boat account, metered minutes, overage) is retired. No imports, so scripts/stripe-setup.mjs can read
 * PLAN_CONFIG with Node's type stripping.
 */
export type Plan = "local" | "teams";
/** The paid plan, a Stripe subscription (the plugin's plan name, subscription.plan). */
export type PaidPlan = Exclude<Plan, "local">;
export const PAID_PLANS: readonly PaidPlan[] = ["teams"];
export const isPaidPlan = (p: unknown): p is PaidPlan => p === "teams";
/**
 * Subscription rows that entitle an org. Dorks Cloud ("cloud") is retired: no one can subscribe to it any more, and a subscription
 * to it that is still running reads as Dorks Teams until it ends (sandboxes on Dorks' Boat account stopped with the plan).
 */
const SUBSCRIBED_PLANS = ["teams", "cloud"] as const;

/** What the plan includes of production-like testing each month (src/prodlike/limits.ts meters and enforces it). */
export type ProdlikeAllowance = {
  /** Spans boxes may send to Dorks' Sentry project, all the org's boxes together. */
  spans: number;
  /** Error events boxes may send there. */
  errors: number;
  /** Hosted data only (Dorks runs the Neon project): the scrubbed copy's size. Your own Neon is not limited. */
  hostedStorageGb: number;
  /** Hosted data only: compute the boxes' database branches may use. */
  hostedComputeCuHours: number;
};

/**
 * Dictation on Dorks' own account with the speech-to-text provider, for a plan that includes it (src/runtime/dictation.ts). It is a
 * courtesy and is not metered: these only keep Dorks' key from being abused.
 */
export type DictationPlan = {
  /** The longest one recording runs before it is accepted by itself. */
  recordingMinutes: number;
  /** Recordings a member may start a day (the dictation routes also allow 20 a minute). */
  recordingsPerDay: number;
};

export type Entitlements = {
  plan: Plan;
  /** Fair-use cap on members (not sold); invitations count toward it. */
  memberLimit: number;
  members: number;
  /** Both plans may run BYOB sessions on the dorks-cloud Worker. */
  orgRuntime: boolean;
  /** Epoch milliseconds the current billing period ends, null without a subscription. */
  periodEnd: number | null;
  /** The org's trial, null when it is not on one (see Trial). */
  trial: Trial | null;
  /** The monthly allowance for production-like testing on this plan (zeros on local). */
  prodlike: ProdlikeAllowance;
  /**
   * @deprecated Dorks Cloud's sandbox credit, retired: always off. Kept for apps released before, which still read them.
   * Sandboxes always run on the org's own Boat key.
   */
  cloudCredit: false;
  includedMinutes: 0;
  usedMinutes: 0;
  overage: { enabled: false; capCents: 0; spentCents: 0 };
  maxConcurrentSandboxes: 0;
};

/**
 * A trial of Dorks Teams: PLAN_CONFIG.teams.trialDays through Stripe Checkout (card required); the subscription is "trialing" until
 * endsAt (epoch ms), then Stripe charges it and it is plain Teams. Once per org and once per account (billing_trials, migration 0021).
 * (Dorks Cloud's "cloud_hours" trial is retired with the plan.)
 */
export type TrialKind = "teams_days";
export type Trial = { kind: "teams_days"; endsAt: number | null };

const NO_PRODLIKE: ProdlikeAllowance = { spans: 0, errors: 0, hostedStorageGb: 0, hostedComputeCuHours: 0 };

/** Every pricing and limit number in one place (billing reads these too; scripts/stripe-setup.mjs makes the prices from them). */
export const PLAN_CONFIG = {
  /** Dorks Free: one member, with a local or BYOB cloud workspace. No subscription. */
  local: { name: "Dorks Free", memberLimit: 1, prodlike: NO_PRODLIKE, dictation: null },
  /**
   * Dorks Teams, the one paid plan: realtime collaboration, hosted automations and production-like testing. Both plans bring
   * their own Boat and AI accounts. The price includes the Sentry project boxes report to and
   * hosted Neon within the allowance below; past it production-like testing pauses until the next month, nothing is billed extra.
   */
  teams: {
    name: "Dorks Teams",
    priceCentsPerMonth: 1000, // flat per org, no seats
    priceCentsPerYear: 9600, // the same, paid yearly (two months free)
    memberLimit: 50, // fair use
    trialDays: 14, // free trial through Checkout (card required), converts automatically
    prodlike: { spans: 1_000_000, errors: 1_000, hostedStorageGb: 2, hostedComputeCuHours: 20 } satisfies ProdlikeAllowance,
    /** Dictation on Dorks' account with the provider: included, not metered. A recording runs five minutes at most, and a member starts 200 a day at most. */
    dictation: { recordingMinutes: 5, recordingsPerDay: 200 } satisfies DictationPlan,
  },
} as const;

/**
 * What the hosted production-like data costs Dorks (src/prodlike/setup.ts records it hourly in twin_usage, for our own books; customers are
 * never billed for it): Neon's list prices, compute per CU-hour and storage per GB-month.
 */
export const TWIN_PRICING = { computeCentsPerCuHour: 10.6, storageCentsPerGbMonth: 35 } as const;
export const twinCents = (computeSeconds: number, storageByteHours: number) =>
  Math.round(((computeSeconds / 3600) * TWIN_PRICING.computeCentsPerCuHour + (storageByteHours / 1e9 / 730) * TWIN_PRICING.storageCentsPerGbMonth) * 1e4) / 1e4;

/** Statuses that keep the paid plan (past_due: Stripe is still retrying the payment). */
const ENTITLED = ["active", "trialing", "past_due"];
export const paidSubscriptionBindings = [...SUBSCRIBED_PLANS, ...ENTITLED];
export const paidSubscriptionFilter = `plan in (${SUBSCRIBED_PLANS.map(() => "?").join(", ")}) and status in (${ENTITLED.map(() => "?").join(", ")})`;

export type SubscriptionRow = {
  id: string;
  plan: string;
  status: string;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  periodStart: string | number | null;
  periodEnd: string | number | null;
  trialEnd: string | number | null;
};

/** Better Auth writes dates to D1 as ISO-8601 text; tolerate epoch numbers too. */
export const epochMs = (v: string | number | null | undefined) => (v === null || v === undefined ? null : typeof v === "number" ? v : Date.parse(v) || null);

/** Start of the current UTC month: the period of an org without a subscription period. */
export const monthStart = (now = new Date()) => Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);

/** The org's paid subscription that still entitles it, if any (a retired Dorks Cloud one too: it reads as Teams). */
export async function activeSubscription(env: Env, orgId: string) {
  return env.DB.prepare(
    `select id, plan, status, "stripeCustomerId", "stripeSubscriptionId", "periodStart", "periodEnd", "trialEnd" from "subscription"
     where "referenceId" = ? and ${paidSubscriptionFilter}
     order by "periodEnd" desc limit 1`,
  )
    .bind(orgId, ...paidSubscriptionBindings)
    .first<SubscriptionRow>();
}

export const periodStartOf = (sub: SubscriptionRow | null) => epochMs(sub?.periodStart) ?? monthStart();

export function planForSubscription(env: Env, subscribed: boolean): Plan {
  // Local only: DEV=1 with DEV_PLAN=teams and no Stripe key puts every org without a subscription on Teams.
  const devPlan = (env as Env & { DEV_PLAN?: string }).DEV_PLAN;
  const dev = env.DEV === "1" && !env.STRIPE_SECRET_KEY && (devPlan === "teams" || devPlan === "cloud");
  return subscribed || dev ? "teams" : "local";
}

export const planForOrg = async (env: Env, orgId: string): Promise<Plan> => planForSubscription(env, !!(await activeSubscription(env, orgId)));

export async function entitlementsFor(env: Env, orgId: string): Promise<Entitlements> {
  const [sub, members] = await Promise.all([
    activeSubscription(env, orgId),
    env.DB.prepare('select count(*) as n, (select "personalUserId" is not null from "organization" where id = ?1) as personal from "member" where "organizationId" = ?1')
      .bind(orgId)
      .first<{ n: number; personal: number | null }>(),
  ]);
  const plan = planForSubscription(env, !!sub);
  const c = PLAN_CONFIG[plan];
  return {
    plan,
    // A personal workspace is one person on every plan (a paid one runs here too); a team is where others are invited.
    memberLimit: members?.personal ? 1 : c.memberLimit,
    members: members?.n ?? 0,
    orgRuntime: true,
    periodEnd: epochMs(sub?.periodEnd),
    trial: sub?.status === "trialing" ? { kind: "teams_days", endsAt: epochMs(sub.trialEnd) } : null,
    prodlike: c.prodlike,
    cloudCredit: false,
    includedMinutes: 0,
    usedMinutes: 0,
    overage: { enabled: false, capCents: 0, spentCents: 0 },
    maxConcurrentSandboxes: 0,
  };
}

export type SandboxBudget = { allowed: true; remainingMinutes: number; maxConcurrentSandboxes: number } | { allowed: false; code: "no_plan"; message: string };

const NO_CREDIT = "Dorks no longer runs sandboxes on its own Boat account: connect your team's Boat in Settings to keep going.";

/**
 * Sandboxes on Dorks' Boat credit ended with Dorks Cloud: always refused. src/cloud-credit keeps running only to stop and clean up
 * what orgs still have on Dorks' account (its sweep revokes their keys), and reads this.
 */
export async function sandboxBudget(_env: Env, _orgId: string): Promise<SandboxBudget> {
  return { allowed: false, code: "no_plan", message: NO_CREDIT };
}

/** Why an org has no cloud credit: always the same now (cloud credit's grant). */
export const exhausted = (_ent?: unknown): Extract<SandboxBudget, { allowed: false }> => ({ allowed: false, code: "no_plan", message: NO_CREDIT });

/** Whether the org (and the account asking) may start a trial of this kind; the reason when not. */
export type TrialEligibility = { eligible: true } | { eligible: false; code: "trial_used" | "subscribed"; message: string };

/**
 * The Teams trial, once per org and once per account (the user who starts it), recorded in billing_trials when it starts; also not
 * when Stripe already shows a trial for the org (the plugin's trialStart), and only without a subscription.
 */
export async function trialEligibility(env: Env, orgId: string, userId: string, _kind: TrialKind = "teams_days"): Promise<TrialEligibility> {
  const [sub, row] = await Promise.all([
    activeSubscription(env, orgId),
    env.DB.prepare(
      `select
         exists (select 1 from billing_trials where kind = 'teams_days' and org_id = ?1) as org_used,
         exists (select 1 from billing_trials where kind = 'teams_days' and user_id = ?2) as user_used,
         exists (select 1 from "subscription" where "referenceId" = ?1 and "trialStart" is not null) as stripe_used`,
    )
      .bind(orgId, userId)
      .first<{ org_used: number; user_used: number; stripe_used: number }>(),
  ]);
  if (row?.org_used || row?.stripe_used) return { eligible: false, code: "trial_used", message: "This organization has already had its Dorks Teams trial. Subscribe to continue." };
  if (row?.user_used) return { eligible: false, code: "trial_used", message: "Your account has already had a Dorks Teams trial. Subscribe to continue." };
  if (sub) return { eligible: false, code: "subscribed", message: "This organization already subscribes to Dorks Teams." };
  return { eligible: true };
}

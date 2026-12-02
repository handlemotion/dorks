import { stripe as stripePlugin, type StripePlan } from "@better-auth/stripe";
import Stripe from "stripe";
import { STRIPE } from "./billing-config";
import { checkoutParams, onTrialEvent } from "./billing-trials";
import { entitlementsFor, sandboxBudget } from "./entitlements";
import { can, orgRole } from "./teams";

/**
 * Billing: Stripe through @better-auth/stripe, subscriptions referenced to organizations. One plan, Dorks Teams: one flat price per
 * org, monthly or yearly. Nothing is metered or billed by usage; the production-like testing allowance is enforced instead
 * (src/prodlike/limits.ts). Prices and limits: PLAN_CONFIG in src/entitlements.ts; Stripe objects: src/billing-config.ts.
 */
export { entitlementsFor, sandboxBudget };

export const billingConfigured = (env: Env) => !!env.STRIPE_SECRET_KEY;

let client: Stripe | undefined;
/** One Stripe client per isolate, on fetch (Workers). Webhook signatures use SubtleCrypto (constructEventAsync). */
export const stripeClient = (env: Env) =>
  (client ??= new Stripe(env.STRIPE_SECRET_KEY || "sk_test_unconfigured", {
    httpClient: Stripe.createFetchHttpClient(),
    maxNetworkRetries: 2,
  }));

type PriceIds = Record<keyof typeof STRIPE.lookupKeys, string | undefined>;
let priceIds: Promise<PriceIds> | undefined;
/** Price ids by lookup key (created by scripts/stripe-setup.mjs), fetched once per isolate. */
function lookupPrices(env: Env) {
  priceIds ??= (async () => {
    const keys = STRIPE.lookupKeys;
    const { data } = await stripeClient(env).prices.list({ lookup_keys: Object.values(keys), active: true, limit: 10 });
    const byKey = new Map(data.map((p) => [p.lookup_key, p.id]));
    return Object.fromEntries(Object.entries(keys).map(([name, key]) => [name, byKey.get(key)])) as PriceIds;
  })().catch((e) => {
    priceIds = undefined; // retry on the next request
    throw e;
  });
  return priceIds;
}

/**
 * The plugin's plans: Teams, its monthly price with the yearly one as the plugin's annual price (`annual: true` at checkout).
 */
async function plans(env: Env): Promise<StripePlan[]> {
  const p = await lookupPrices(env);
  if (!p.teams || !p.teamsYearly) throw new Error("Stripe prices missing: run scripts/stripe-setup.mjs against this Stripe account");
  return [
    { name: "teams", priceId: p.teams, annualDiscountPriceId: p.teamsYearly },
    // Subscriptions on retired prices keep resolving to a plan (by lookup key, archived or not) until they end: Teams at its old
    // price, and Dorks Cloud, which reads as Teams (src/entitlements.ts). Nobody can check out on them (upgrades find "teams" first).
    ...STRIPE.legacyLookupKeys.map((l) => ({ name: l.plan, lookupKey: l.lookupKey })),
  ];
}

/** Owners manage billing (the "billing: manage" permission of src/teams.ts); any member may read it. */
export const canManageBilling = (role: string | null) => can(role, { billing: ["manage"] });

/** The Better Auth plugin: subscriptions reference organizations (customerType "organization"). */
export const billing = (env: Env) =>
  stripePlugin({
    stripeClient: stripeClient(env),
    stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET ?? "",
    organization: { enabled: true },
    onEvent: (event) => onTrialEvent(env, event),
    subscription: {
      enabled: true,
      plans: () => plans(env),
      // Promotion codes, and the Teams trial (src/billing-trials.ts).
      getCheckoutSessionParams: ({ user, plan, subscription }) => checkoutParams(env, subscription.referenceId, user.id, plan.name),
      authorizeReference: async ({ user, referenceId, action }) => {
        const role = await orgRole(env.DB, referenceId, user.id);
        return action === "list-subscription" ? role !== null : canManageBilling(role);
      },
    },
  });

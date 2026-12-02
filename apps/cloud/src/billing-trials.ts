import type Stripe from "stripe";
import { stripeClient } from "./billing";
import { PLAN_CONFIG, trialEligibility } from "./entitlements";

/**
 * The Dorks Teams trial (the Trial type and trialEligibility in src/entitlements.ts; rows in billing_trials): Stripe Checkout with
 * trial_period_days (card required). getCheckoutSessionParams adds it when the org and the account are eligible; the webhook records
 * the trial once the subscription is trialing, and ends at once (charges) a trial that slipped past the one-per-org/account rule (two
 * checkouts open at the same time). Dorks Cloud's sandbox-hours trial is retired with the plan.
 */

/**
 * Extra params for the plugin's subscription Checkout session: promotion codes are always accepted,
 * and Teams gets its trial when this org and account may have it.
 */
export async function checkoutParams(env: Env, orgId: string, userId: string, plan: string): Promise<{ params: Stripe.Checkout.SessionCreateParams }> {
  const promo = { allow_promotion_codes: true } as const;
  if (plan !== "teams" || !(await trialEligibility(env, orgId, userId)).eligible) return { params: promo };
  return {
    params: {
      ...promo,
      mode: "subscription",
      payment_method_collection: "always",
      subscription_data: {
        trial_period_days: PLAN_CONFIG.teams.trialDays,
        // Card is always collected; should it be missing anyway, the trial ends canceled rather than unpaid.
        trial_settings: { end_behavior: { missing_payment_method: "cancel" } },
      },
    },
  };
}

/** Records a Teams trial from a trialing subscription (webhook); a second one for the org or the account ends now. */
export async function recordTeamsTrial(env: Env, sub: Stripe.Subscription) {
  const orgId = sub.metadata?.referenceId;
  const userId = sub.metadata?.userId;
  if (sub.status !== "trialing" || !sub.trial_end || !orgId || !userId) return;
  const customer = typeof sub.customer === "string" ? sub.customer : sub.customer.id;
  await env.DB.prepare(
    `insert into billing_trials (kind, org_id, user_id, started_at, ends_at, stripe_customer_id, stripe_ref)
     values ('teams_days', ?1, ?2, ?3, ?4, ?5, ?6) on conflict do nothing`,
  )
    .bind(orgId, userId, (sub.trial_start ?? Math.floor(Date.now() / 1000)) * 1000, sub.trial_end * 1000, customer, sub.id)
    .run();
  const { results } = await env.DB.prepare("select stripe_ref from billing_trials where kind = 'teams_days' and (org_id = ? or user_id = ?)").bind(orgId, userId).all<{ stripe_ref: string | null }>();
  if (results.some((r) => r.stripe_ref !== sub.id)) {
    console.error("second Teams trial ended at once", orgId, userId, sub.id);
    await stripeClient(env).subscriptions.update(sub.id, { trial_end: "now", proration_behavior: "none" });
  }
}

/** The Stripe webhook's events the trial needs (the plugin's onEvent, after its own handling). */
export async function onTrialEvent(env: Env, event: Stripe.Event) {
  switch (event.type) {
    case "customer.subscription.created":
    case "customer.subscription.updated":
      return recordTeamsTrial(env, event.data.object);
  }
}

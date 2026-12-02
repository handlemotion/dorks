import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { getAuth } from "./auth";
import { billingConfigured, canManageBilling } from "./billing";
import { STRIPE } from "./billing-config";
import { activeSubscription, entitlementsFor, isPaidPlan, PLAN_CONFIG, trialEligibility, type Plan } from "./entitlements";
import { session, type AppEnv } from "./session";
import { orgRole } from "./teams";
import { fail } from "./util";

// Routes live apart from src/billing.ts (the Better Auth plugin, loaded by src/auth.ts) so nothing src/auth.ts
// imports needs src/session.ts, which imports src/auth.ts: route modules are imported by src/index.ts only.

// /v1/billing/*. The Stripe webhook is the plugin's, POST /api/auth/stripe/webhook.
export const billingRoutes = new Hono<AppEnv>();

/** `:orgId` must be one of the user's orgs (404 otherwise); `manage`: owners only (403 otherwise). */
const orgMember = (manage: boolean) =>
  createMiddleware<AppEnv>(async (c, next) => {
    const role = await orgRole(c.env.DB, c.req.param("orgId")!, c.get("userId"));
    if (!role) return fail(404, "not_found", "No such organization");
    if (manage && !canManageBilling(role)) return fail(403, "forbidden", "Only the owner of this team can change its billing");
    await next();
  });

const configured = createMiddleware<AppEnv>(async (c, next) => {
  if (!billingConfigured(c.env)) return fail(503, "unavailable", "Billing is not configured");
  await next();
});

/** A Better Auth APIError as the AppError body; anything else goes on to onError. */
const authFail = (e: unknown) => {
  const err = e as { statusCode?: unknown; body?: { code?: string; message?: string }; message?: string };
  if (typeof err.statusCode !== "number") throw e;
  return fail(err.statusCode, err.body?.code?.toLowerCase() ?? "invalid", err.body?.message ?? err.message ?? "Billing request failed");
};

const bodyOf = (c: { req: { json: <T>() => Promise<T> } }) => c.req.json<Record<string, unknown>>().catch(() => ({}) as Record<string, unknown>);
const url = (v: unknown) => (typeof v === "string" && v.length > 0 && v.length < 2000 ? v : undefined);
const done = (status: string) => `/v1/billing/done?status=${status}`;

const planInfo = (plan: Plan) => {
  const c = PLAN_CONFIG[plan];
  return {
    name: c.name,
    monthlyCents: "priceCentsPerMonth" in c ? c.priceCentsPerMonth : 0,
    yearlyCents: "priceCentsPerYear" in c ? c.priceCentsPerYear : 0,
    memberLimit: c.memberLimit,
    prodlike: c.prodlike,
    /** @deprecated Dorks Cloud's sandbox minutes, retired; 0 for apps that still read them. */
    includedMinutes: 0,
    maxConcurrentSandboxes: 0,
  };
};

/** The Teams trial (GET /plans and /orgs/:orgId/trials): needs a card up front; once per org and account. */
const TRIAL = { kind: "teams_days", days: PLAN_CONFIG.teams.trialDays, cardRequired: true, convertsAutomatically: true } as const;

/** Prices and limits, for the app's plan step. One paid plan: Dorks Teams, monthly or yearly. */
billingRoutes.get("/plans", (c) => c.json({ currency: STRIPE.currency, plans: { local: planInfo("local"), teams: planInfo("teams") }, trials: { teams: TRIAL } }));

/** The org's Teams trial for the asking user: whether it may start (and why not), and the one running (entitlements' trial). */
billingRoutes.get("/orgs/:orgId/trials", session, orgMember(false), async (c) => {
  const orgId = c.req.param("orgId");
  const [teams, ent] = await Promise.all([trialEligibility(c.env, orgId, c.get("userId")), entitlementsFor(c.env, orgId)]);
  return c.json({ teams: { ...TRIAL, ...teams }, current: ent.trial });
});

/**
 * Body {plan: "teams", annual?: boolean, trial?: boolean, successUrl?, cancelUrl?, returnUrl?}. Owner only. Answers {url, trial}:
 * Stripe Checkout when the org has no subscription (monthly, or yearly with annual: true); otherwise the subscription changes in
 * place (monthly and yearly switch, prorated) and url is returnUrl. The first checkout includes the 14-day trial when the org and
 * the account never had one (trial: {kind: "teams_days", days}; null otherwise); trial: true asks for it and is refused (409
 * trial_used / subscribed) when it does not apply.
 */
billingRoutes.post("/orgs/:orgId/checkout", session, configured, orgMember(true), async (c) => {
  const body = await bodyOf(c);
  if (body.plan !== undefined && !isPaidPlan(body.plan)) return fail(400, "invalid", body.plan === "cloud" ? "Dorks Cloud is no longer offered: subscribe to Dorks Teams" : 'plan must be "teams"');
  if (body.annual !== undefined && typeof body.annual !== "boolean") return fail(400, "invalid", "annual must be true or false");
  if (body.trial !== undefined && typeof body.trial !== "boolean") return fail(400, "invalid", "trial must be true or false");
  if (body.trial === false) return fail(400, "invalid", "trial: false is not supported: the first checkout includes the trial when the org and account can have it");
  const orgId = c.req.param("orgId");
  const current = await activeSubscription(c.env, orgId);
  const eligible = await trialEligibility(c.env, orgId, c.get("userId"));
  if (body.trial === true && !eligible.eligible) return fail(409, eligible.code, eligible.message);
  try {
    const res = await getAuth(c.env).api.upgradeSubscription({
      headers: c.req.raw.headers,
      body: {
        plan: "teams",
        annual: body.annual === true,
        referenceId: orgId,
        customerType: "organization",
        successUrl: url(body.successUrl) ?? done("success"),
        cancelUrl: url(body.cancelUrl) ?? done("cancel"),
        returnUrl: url(body.returnUrl) ?? done("updated"),
        disableRedirect: true,
      },
    });
    return c.json({ url: res.url, trial: eligible.eligible && !current ? { kind: "teams_days", days: PLAN_CONFIG.teams.trialDays } : null });
  } catch (e) {
    return authFail(e);
  }
});

/** Body {returnUrl?}. Stripe's customer portal for the org: payment method, invoices, cancel (at the period's end). */
billingRoutes.post("/orgs/:orgId/portal", session, configured, orgMember(true), async (c) => {
  const body = await bodyOf(c);
  try {
    const res = await getAuth(c.env).api.createBillingPortal({
      headers: c.req.raw.headers,
      body: { referenceId: c.req.param("orgId"), customerType: "organization", returnUrl: url(body.returnUrl) ?? done("portal"), disableRedirect: true },
    });
    return c.json({ url: res.url });
  } catch (e) {
    return authFail(e);
  }
});

/** Where Checkout and the portal return to when the caller gave no URL of its own. */
billingRoutes.get("/done", (c) =>
  c.html(
    `<!doctype html><meta name="viewport" content="width=device-width"><title>Dorks</title><p style="font:17px system-ui;margin:3em;text-align:center">${
      ({ cancel: "Checkout canceled.", success: "You're on Dorks Teams.", updated: "Your plan was updated." } as Record<string, string>)[c.req.query("status") ?? ""] ?? "Done."
    } You can go back to Dorks.</p>`,
  ),
);

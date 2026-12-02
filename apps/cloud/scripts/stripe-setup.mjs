// Creates (or finds) the Stripe objects src/billing-config.ts describes, priced from PLAN_CONFIG (src/entitlements.ts), idempotently:
// the Dorks Teams product and its monthly and yearly prices, addressed by lookup key. Changing an amount in the config creates a new
// price and moves the lookup key to it (the old price stays for existing subscriptions, under a legacy key). Retires what Dorks Cloud
// used (its products and prices archived), and saves a default customer portal configuration when the
// account has none.
//
//   node --env-file=.dev.vars scripts/stripe-setup.mjs            # test mode (refuses sk_live_ / rk_live_ keys)
//   node --env-file=.dev.vars scripts/stripe-setup.mjs --live     # only when the owner means it
import Stripe from "stripe";
import { STRIPE } from "../src/billing-config.ts";
import { PLAN_CONFIG } from "../src/entitlements.ts";

const key = process.env.STRIPE_SECRET_KEY;
if (!key) throw new Error("STRIPE_SECRET_KEY is not set (node --env-file=.dev.vars scripts/stripe-setup.mjs)");
const live = /^(sk|rk)_live_/.test(key);
if (live && !process.argv.includes("--live")) throw new Error("That is a live-mode key; pass --live if you mean it");
const stripe = new Stripe(key);
const log = (msg) => console.log(`${live ? "[LIVE] " : "[test] "}${msg}`);

// --- Products ---
async function product({ id, name }) {
  try {
    const p = await stripe.products.retrieve(id);
    if (!p.active || p.name !== name) await stripe.products.update(id, { active: true, name });
    log(`product ${id} (exists)`);
    return p;
  } catch (e) {
    if (e?.code !== "resource_missing") throw e;
    const p = await stripe.products.create({ id, name });
    log(`product ${id} (created)`);
    return p;
  }
}

// --- Prices, by lookup key ---
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function shape(p) {
  return {
    product: typeof p.product === "string" ? p.product : p.product.id,
    currency: p.currency,
    interval: p.recurring?.interval,
    usage_type: p.recurring?.usage_type,
    meter: p.recurring?.meter ?? undefined,
    billing_scheme: p.billing_scheme,
    unit_amount_decimal: p.billing_scheme === "per_unit" ? Number(p.unit_amount_decimal) : undefined,
    tiers: p.tiers?.map((t) => ({ up_to: t.up_to ?? "inf", unit_amount_decimal: Number(t.unit_amount_decimal ?? t.unit_amount ?? 0) })),
  };
}
function wanted(params) {
  return {
    product: params.product,
    currency: params.currency,
    interval: params.recurring.interval,
    usage_type: params.recurring.usage_type ?? "licensed",
    meter: params.recurring.meter,
    billing_scheme: params.billing_scheme ?? "per_unit",
    unit_amount_decimal: params.billing_scheme === "tiered" ? undefined : Number(params.unit_amount_decimal ?? params.unit_amount),
    tiers: params.tiers?.map((t) => ({ up_to: t.up_to, unit_amount_decimal: Number(t.unit_amount_decimal ?? t.unit_amount ?? 0) })),
  };
}
async function price(lookupKey, params) {
  const { data } = await stripe.prices.list({ lookup_keys: [lookupKey], active: true, expand: ["data.tiers"], limit: 1 });
  const existing = data[0];
  if (existing && same(shape(existing), wanted(params))) return (log(`price ${lookupKey}: ${existing.id} (exists)`), existing);
  const p = await stripe.prices.create({ ...params, lookup_key: lookupKey, transfer_lookup_key: true });
  log(`price ${lookupKey}: ${p.id} (${existing ? `replaces ${existing.id}` : "created"})`);
  return p;
}

// The $5 Teams price, if it still holds the monthly key: it keeps a legacy key so its subscriptions still resolve to Teams.
async function keepLegacy(lookupKey, legacyKey, cents) {
  const { data } = await stripe.prices.list({ lookup_keys: [lookupKey], active: true, limit: 1 });
  const p = data[0];
  if (p && p.unit_amount === cents) {
    await stripe.prices.update(p.id, { lookup_key: legacyKey, transfer_lookup_key: true, active: false });
    log(`price ${p.id} (${cents}¢) archived, now ${legacyKey}`);
  }
}

const teams = await product(STRIPE.products.teams);
await keepLegacy(STRIPE.lookupKeys.teams, "dorks_teams_monthly_500", 500);
const flat = (interval, cents, label) => ({ product: teams.id, currency: STRIPE.currency, recurring: { interval }, unit_amount: cents, nickname: `${PLAN_CONFIG.teams.name} (${label}, per org)` });
await price(STRIPE.lookupKeys.teams, flat("month", PLAN_CONFIG.teams.priceCentsPerMonth, "monthly"));
await price(STRIPE.lookupKeys.teamsYearly, flat("year", PLAN_CONFIG.teams.priceCentsPerYear, "yearly"));

// --- Retired with Dorks Cloud: archive (never delete: invoices and running subscriptions keep them) ---
for (const id of STRIPE.retiredProducts) {
  try {
    for await (const p of stripe.prices.list({ product: id, active: true, limit: 100 })) {
      await stripe.prices.update(p.id, { active: false });
      log(`price ${p.id} of ${id} archived`);
    }
    const prod = await stripe.products.retrieve(id);
    if (prod.active) await stripe.products.update(id, { active: false });
    log(`product ${id} archived`);
  } catch (e) {
    if (e?.code !== "resource_missing") throw e;
  }
}
// The sandbox_minutes meter is left as it is: nothing reports to it any more, and other prices on the account may use it.

// --- Customer portal: Stripe refuses portal sessions until a default configuration exists. ---
const { data: portals } = await stripe.billingPortal.configurations.list({ is_default: true, limit: 1 });
if (portals.length) log(`portal configuration ${portals[0].id} (default exists)`);
else {
  const c = await stripe.billingPortal.configurations.create({
    business_profile: { headline: "Dorks billing" },
    features: {
      customer_update: { enabled: true, allowed_updates: ["email", "address", "tax_id"] },
      invoice_history: { enabled: true },
      payment_method_update: { enabled: true },
      subscription_cancel: { enabled: true, mode: "at_period_end" },
    },
  });
  log(`portal configuration ${c.id} (created${c.is_default ? ", default" : "; set it as default in the Dashboard"})`);
}
log(
  `${PLAN_CONFIG.teams.name}: ${PLAN_CONFIG.teams.priceCentsPerMonth}¢/month or ${PLAN_CONFIG.teams.priceCentsPerYear}¢/year, ${PLAN_CONFIG.teams.trialDays}-day trial through Checkout (no Stripe object needed)`,
);

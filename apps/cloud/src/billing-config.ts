// Stripe's side of the plan in PLAN_CONFIG (src/entitlements.ts, where every price and limit lives): the objects
// scripts/stripe-setup.mjs creates and the worker finds by lookup key, so no price id lives in config or secrets.
// No imports, so the setup script can read it with Node's type stripping.

export const STRIPE = {
  currency: "usd",
  lookupKeys: {
    /** PLAN_CONFIG.teams.priceCentsPerMonth, flat per org, quantity 1. */
    teams: "dorks_teams_monthly",
    /** PLAN_CONFIG.teams.priceCentsPerYear, flat per org, quantity 1 (the plugin's annual price). */
    teamsYearly: "dorks_teams_yearly",
  },
  /**
   * Retired prices that running subscriptions may still be on, by the lookup key they keep (archived in Stripe, so nobody new gets
   * them): Dorks Teams at $5 and Dorks Cloud. The plugin resolves them to a plan until those subscriptions end.
   */
  legacyLookupKeys: [
    { plan: "teams", lookupKey: "dorks_teams_monthly_500" },
    { plan: "cloud", lookupKey: "dorks_cloud_monthly" },
  ],
  products: {
    teams: { id: "dorks_teams", name: "Dorks Teams" },
  },
  /** Retired with Dorks Cloud: archived by the setup script (with their prices), never deleted, so old invoices keep them. */
  retiredProducts: ["dorks_cloud", "dorks_sandbox_overage"],
};

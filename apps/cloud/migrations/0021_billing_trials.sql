-- Trials of the paid plans (src/entitlements.ts Trial, src/billing-trials.ts). One row per trial that started; each kind
-- once per org and once per account (the user who started it), and a Cloud trial once per card. Times are epoch ms.
-- teams_days: Dorks Teams through Stripe Checkout with trial_period_days; recorded from the webhook when the subscription
--   starts trialing (stripe_ref: the Stripe subscription; ends_at: its trial_end). Stripe converts it to paid.
-- cloud_hours: Dorks Cloud with no subscription, minutes (PLAN_CONFIG.cloud.cloudTrialMinutes) of Dorks' Boat sandboxes in
--   all; started once a card is on file (stripe_ref: the SetupIntent), counted from usage_records since started_at.
create table billing_trials (
  kind text not null check (kind in ('teams_days', 'cloud_hours')),
  org_id text not null,
  user_id text not null,
  started_at integer not null,
  ends_at integer,
  minutes integer,
  stripe_customer_id text,
  stripe_ref text,
  card_fingerprint text,
  primary key (kind, org_id)
);
create unique index billing_trials_user_idx on billing_trials (kind, user_id);
-- Orgs that ever had a paid Dorks Cloud subscription (kept after a downgrade or cancel: plan switches change the
-- subscription row in place). Ends a Cloud trial for good and keeps one from starting.
create table billing_cloud_orgs (
  org_id text primary key,
  first_at integer not null
);
create unique index billing_trials_card_idx on billing_trials (kind, card_fingerprint) where card_fingerprint is not null;

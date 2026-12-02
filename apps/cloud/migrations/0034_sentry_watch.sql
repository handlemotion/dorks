-- Sentry triggers for cloud orgs (handlemotion/dorks docs/automations.md, "Sentry"; src/automations/sentry.ts): what the minute cron
-- keeps per org and watched project between reads (lib/sentryWatch.ts SentryWatchState, as JSON), and why it could not read it.
create table sentry_watch (
  org_id text not null,
  key text not null,
  state text not null,
  error text,
  updated_at integer not null,
  primary key (org_id, key)
);

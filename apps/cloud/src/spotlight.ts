// Where the Worker's Sentry data goes in development: Sentry Local's receiver (docs/sentry-local.md). Kept free of imports so
// sentryReport.ts and its tests can read it without the SDK or `cloudflare:workers`.

/** The receiver `sentry local serve` (and the Spotlight desktop app) listens on by default. */
export const SPOTLIGHT_URL = "http://localhost:8969/stream";

/** SENTRY_SPOTLIGHT: a URL, `1`/`true` for the default one, `0`/`false` for none. Unset: the default one under DEV, else none. */
export function spotlightUrl(e: { DEV?: string; SENTRY_SPOTLIGHT?: string }): string | null {
  const v = e.SENTRY_SPOTLIGHT?.trim();
  if (v && /^(0|false|off|no)$/i.test(v)) return null;
  if (v && /^https?:\/\//i.test(v)) return v;
  return v || e.DEV ? SPOTLIGHT_URL : null;
}

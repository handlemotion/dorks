// Sentry Local in development (docs/sentry-local.md): with DEV=1 (.dev.vars) or SENTRY_SPOTLIGHT set, the Worker runs under
// @sentry/cloudflare and sends its errors, request traces and D1 queries to the local receiver (`pnpm dev:sentry`), never to sentry.io.
// Anywhere else (production) the handler is exported as it is: no SDK runs.
import { env } from "cloudflare:workers";
import * as Sentry from "@sentry/cloudflare";
import { spotlightUrl } from "./spotlight";

export function withSentryLocal<H extends ExportedHandler<any, any>>(handler: H): H {
  const sidecarUrl = spotlightUrl(env as { DEV?: string; SENTRY_SPOTLIGHT?: string });
  if (!sidecarUrl) return handler;
  return Sentry.withSentry(
    () => ({
      // Local only: every envelope goes to the receiver (`tunnel`), none to sentry.io, even when .dev.vars has a SENTRY_DSN for
      // sentryReport.ts. The DSN is a placeholder the SDK needs before it creates a transport. Not the `spotlight` option: its
      // integration posts each envelope with a fetch nobody waits for, which the runtime drops once the request has answered, while
      // the transport is flushed with waitUntil.
      dsn: "http://local@localhost/1",
      tunnel: sidecarUrl,
      environment: "development",
      tracesSampleRate: 1,
    }),
    handler,
  );
}

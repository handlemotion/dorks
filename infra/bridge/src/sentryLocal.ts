// Sentry Local in development (docs/sentry-local.md): a bridge daemon started with SENTRY_SPOTLIGHT (`sentry local run -- node
// infra/bridge/dist/cli.mjs`) sends its uncaught errors and logs to that receiver, never to sentry.io. @sentry/node is not bundled
// (scripts/build.mjs keeps it external) and is loaded only then, from the checkout's node_modules, so a box's bridge never loads it,
// and the SENTRY_DSN a box gives the agent's own app is never used here.

type SentryNode = typeof import("@sentry/node");
let sentry: SentryNode | null = null;

export async function startSentryLocal(env: NodeJS.ProcessEnv): Promise<void> {
  const url = env.SENTRY_SPOTLIGHT?.trim();
  if (!url || /^(0|false|off|no)$/i.test(url)) return;
  try {
    sentry = await import("@sentry/node");
  } catch {
    console.error("[bridge] SENTRY_SPOTLIGHT is set but @sentry/node is not installed; Sentry Local is off");
    return;
  }
  // Every envelope goes to the receiver (`tunnel`); the DSN is a placeholder the SDK needs before it creates a transport. Not the
  // `spotlight` option: its integration posts without waiting, so a fatal error's report is lost when the process exits.
  sentry.init({
    dsn: "http://local@localhost/1",
    tunnel: /^https?:\/\//i.test(url) ? url : "http://localhost:8969/stream",
    environment: "development",
    tracesSampleRate: 1,
  });
}

/** A fatal error, sent before the process exits. */
export async function reportFatal(e: unknown): Promise<void> {
  if (!sentry) return;
  sentry.captureException(e);
  await sentry.flush(2000);
}

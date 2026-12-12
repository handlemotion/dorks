// Sentry Local in development (docs/sentry-local.md): the page's errors, page loads, navigations and fetches go to the local
// receiver (`pnpm dev:sentry`, http://localhost:8969/stream), never to sentry.io: there is no DSN. main.tsx loads this only under
// `vp dev` or a build with VITE_SENTRY_SPOTLIGHT set (`sentry local run` sets it), so a release bundle has no SDK.
import * as Sentry from '@sentry/react'
import { setBoundaryReporter } from '@dorks/ui/local-boundary'

export function startSentryLocal(url: string | undefined) {
  if (url && /^(0|false|off|no)$/i.test(url)) return
  const sidecarUrl = url && /^https?:\/\//i.test(url) ? url : 'http://localhost:8969/stream'
  Sentry.init({
    environment: 'development',
    tracesSampleRate: 1,
    // Trace headers only to this page's own origin: the companion's and the Worker's CORS allow no sentry-trace or baggage header.
    tracePropagationTargets: [/^\/(?!\/)/],
    integrations: [Sentry.browserTracingIntegration(), Sentry.spotlightBrowserIntegration({ sidecarUrl })],
  })
  // A menu, popover, dialog or sheet that throws is dropped by its local boundary (@dorks/ui/local-boundary); report it here too.
  setBoundaryReporter((error, { name, componentStack }) => {
    console.error(`[${name}] dropped after an error`, error)
    Sentry.captureException(error, { tags: { boundary: name }, contexts: { react: { componentStack: componentStack ?? null } } })
  })
}

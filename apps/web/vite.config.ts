import { defineConfig, lazyPlugins, type Plugin } from 'vite-plus'
import { tanstackRouter } from '@tanstack/router-plugin/vite'
import viteReact from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { readFileSync } from 'node:fs'

// A static single-page app: `vp build` writes ./dist/client (where apps/desktop's prepare:ui looks), which the desktop shell (or any static host) serves. Relative asset
// URLs and hash-based routing (see src/router.tsx) mean it works from any path or custom scheme with no server rewrite rules.
// lazyPlugins: `vp lint` / `vp fmt` / `vp check` read this config too, and must not load the plugins to do so.
const mockPort = process.env.MOCK_PORT
const mockToken = process.env.MOCK_TOKEN ?? 'mock-owner-token'

export default defineConfig(({ mode }) => ({
  base: mode === 'phone' ? './' : (process.env.VITE_BASE ?? './'),
  build: {
    outDir: 'dist/client',
    emptyOutDir: true,
    // WKWebView loads one bundled local document: fonts and other assets are inlined, and apps/mobile's prepare:thread packs the
    // initial route's chunks into that document and the lazy ones (Shiki grammars, Mermaid, KaTeX…) into the app's bundle, which
    // hands one over when it is first imported.
    ...(mode === 'phone' ? { assetsInlineLimit: Number.POSITIVE_INFINITY, cssCodeSplit: false, modulePreload: false } : {}),
  },
  resolve: { tsconfigPaths: true },
  // ES module workers can split: the diff worker (components/DiffWorkers.tsx) then loads each Shiki grammar on demand instead of inlining all of them.
  worker: { format: mode === 'phone' ? 'iife' : 'es' },
  server: mockPort
    ? {
        proxy: {
          '/api': { target: `http://127.0.0.1:${mockPort}`, changeOrigin: true },
          // Shared images (attachments, screenshots) are served outside /api.
          '/images': { target: `http://127.0.0.1:${mockPort}`, changeOrigin: true },
          // Another Dorks Cloud server's images, through the mock (mock-cloud.ts).
          '/cloud': { target: `http://127.0.0.1:${mockPort}`, changeOrigin: true },
        },
      }
    : undefined,
  plugins: lazyPlugins(() => [
    tanstackRouter({ target: 'react', autoCodeSplitting: true }),
    tailwindcss(),
    viteReact(),
    ...(mode === 'phone' ? [portableDiffWorker, phoneBundlePlugin] : []),
    ...(mockPort
      ? [
          {
            name: 'dorks-mock-runtime',
            apply: 'serve' as const,
            // The phone preview's load gate (scripts/phone-preview.js): /__preview/hold/<ticket> answers once /__preview/ready/<ticket>
            // is called, or after 20 s, so the page's load event waits for the thread to draw.
            configureServer(server: {
              middlewares: { use: (fn: (req: { url?: string }, res: { setHeader(k: string, v: string): void; end(body?: unknown): void }, next: () => void) => void) => void }
            }) {
              const held = new Map<string, (() => void)[]>()
              const done = new Set<string>()
              const pixel = Buffer.from('R0lGODlhAQABAAAAACw=', 'base64')
              server.middlewares.use((req, res, next) => {
                const match = /^\/__preview\/(hold|ready)\/(\w+)/.exec(req.url ?? '')
                if (!match) return next()
                const [, kind, ticket] = match
                res.setHeader('cache-control', 'no-store')
                if (kind === 'ready') {
                  done.add(ticket)
                  for (const release of held.get(ticket) ?? []) release()
                  held.delete(ticket)
                  return res.end()
                }
                // Once: a ticket made ready before its 20 s ran out is released again by the timer.
                let sent = false
                const release = () => {
                  if (sent) return
                  sent = true
                  res.setHeader('content-type', 'image/gif')
                  res.end(pixel)
                }
                if (done.has(ticket)) return release()
                held.set(ticket, [...(held.get(ticket) ?? []), release])
                setTimeout(release, 20000)
              })
            },
            transformIndexHtml(html: string) {
              const boot = `<script>window.__DORKS__={apiUrl:location.origin,ownerToken:${JSON.stringify(mockToken)}};</script>`
              // ?phone=<dork id>: the iPhone app's thread, with a stand-in for its host and chrome (scripts/phone-preview.js).
              const phone = `<script>${readFileSync(new URL('./scripts/phone-preview.js', import.meta.url), 'utf8')}</script>`
              return html.replace('</head>', () => `${boot}${phone}</head>`)
            },
          },
        ]
      : []),
  ]),
}))

// The portable worker already bundles its own highlighter. It runs from a Blob in the local document.
const portableDiffWorker: Plugin = {
  name: 'dorks-phone-diff-worker',
  enforce: 'pre',
  resolveId(id, importer) {
    if (id === '@pierre/diffs/worker/worker.js?worker') {
      return this.resolve('@pierre/diffs/worker/worker-portable.js?worker&inline', importer, { skipSelf: true })
    }
  },
}

// In `--mode phone` (the iPhone WKWebView thread bundle), boot from the minimal phone entry and omit the desktop composer
// module so desktop-only routes, AppFrame, ConnectionGate, ChatComposer and ComposerMenu never bloat thread.html.
const PHONE_NOOP = '\0dorks-phone-desktop-composer-noop'
const phoneBundlePlugin: Plugin = {
  name: 'dorks-phone-bundle',
  enforce: 'pre',
  resolveId(id, importer) {
    if (id === '/src/main.tsx') return this.resolve('/src/phone/main.tsx', importer, { skipSelf: true })
    if (id === './DesktopComposerSection' && importer?.endsWith('/SessionChat.tsx')) return PHONE_NOOP
  },
  load(id) {
    if (id === PHONE_NOOP) return 'export const DesktopComposerSection = () => null; export const restoreAttachments = () => {};'
  },
}

import { createContext, useContext, useState, useSyncExternalStore } from 'react'
import { ArrowUpRightIcon } from '@dorks/ui/icons'
import { Button } from '@dorks/ui/button'
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '@dorks/ui/dialog'
import { PreviewBrowser, type PreviewServer, type PreviewSession } from './PreviewBrowser'
import { ChatContentCard, CHAT_CARD_ACTION } from './ChatContentCard'
import { Tip } from './Tip'
import { openExternal } from '../lib/desktop'
import { PREVIEW_SANDBOX } from '../lib/previewSandbox'

/** The session's running previews (`dork.previews`) and how the thread opens one. */
export const ShownPreviews = createContext<{ servers: PreviewServer[]; session?: PreviewSession; onOpen?: (url: string) => void }>({ servers: [] })

/** The thread asked Chat details to open a preview: bumped per ask, so the panel can act on one it mounts after (it was hidden). */
let request = { n: 0, url: '' }
const listeners = new Set<() => void>()
export function requestPreview(url: string) {
  request = { n: request.n + 1, url }
  for (const l of listeners) l()
}
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => void listeners.delete(l)
}
export const usePreviewRequest = () =>
  useSyncExternalStore(
    subscribe,
    () => request,
    () => request,
  )

export const isPreviewShow = (name: string) => name === 'mcp__dorks__preview_show'

/** The card for a `preview_show` call with this input; null when the session no longer lists a preview on that port. */
export function PreviewCard({ input }: { input?: Record<string, unknown> }) {
  const { servers, session, onOpen } = useContext(ShownPreviews)
  const server = servers.find((s) => s.port !== undefined && s.port === input?.port)
  const [open, setOpen] = useState(false)
  if (!server) return null

  const openLabel = `Open ${server.name} in preview`
  const trigger = (
    <button
      type="button"
      aria-label={openLabel}
      onClick={onOpen ? () => onOpen(server.url) : undefined}
      className="absolute inset-0 cursor-pointer rounded-[inherit] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
    />
  )
  return (
    <section aria-label={`Preview: ${server.name}`} data-testid="preview-card">
      <ChatContentCard
        className="max-w-sm"
        label={
          <span className="flex min-w-0 items-baseline gap-2" title={server.url}>
            <span className="shrink-0 font-medium">:{server.port}</span>
            <span className="truncate">{server.url}</span>
          </span>
        }
        action={
          <Tip label="Open in browser">
            <Button variant="ghost" size="icon-xs" className={CHAT_CARD_ACTION} aria-label="Open in browser" onClick={() => openExternal(server.url)}>
              <ArrowUpRightIcon />
            </Button>
          </Tip>
        }
      >
        <div className="relative aspect-[16/10] rounded-[inherit] bg-white">
          {/* Scale a wider viewport into the thumbnail. The overlay button owns pointer and keyboard interaction. */}
          <iframe
            src={server.html ? undefined : server.url}
            srcDoc={server.html}
            sandbox={server.html ? undefined : PREVIEW_SANDBOX}
            title={`${server.name} preview`}
            tabIndex={-1}
            aria-hidden
            loading="lazy"
            className="pointer-events-none absolute top-0 left-0 h-[250%] w-[250%] origin-top-left scale-40 border-0"
          />
          {onOpen ? (
            trigger
          ) : (
            <Dialog open={open} onOpenChange={setOpen}>
              <DialogTrigger render={trigger} />
              <DialogContent showCloseButton={false} className="top-0 left-0 flex h-dvh max-w-none! translate-none flex-col rounded-none!">
                <DialogTitle className="sr-only">{server.name} preview</DialogTitle>
                <PreviewBrowser server={server} session={session} onBack={() => setOpen(false)} backLabel="Back to chat" />
              </DialogContent>
            </Dialog>
          )}
        </div>
      </ChatContentCard>
    </section>
  )
}

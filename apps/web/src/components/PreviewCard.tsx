import { createContext, useContext, useState, useSyncExternalStore } from 'react'
import { ArrowUpRightIcon } from '@dorks/ui/icons'
import { Button } from '@dorks/ui/button'
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '@dorks/ui/dialog'
import { PreviewBrowser, type PreviewServer, type PreviewSession } from './PreviewBrowser'
import { ChatContentCard, CHAT_CARD_ACTION } from './ChatContentCard'
import { Tip } from './Tip'
import { openExternal } from '../lib/desktop'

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
        <div className="relative aspect-[16/10] overflow-hidden rounded-[inherit] bg-background">
          {/* Static browser-window placeholder so transcripts with many previews do not mount live scaled iframes. */}
          <div aria-hidden className="flex size-full flex-col">
            <div className="flex items-center gap-1.5 border-b border-border/60 px-3 py-2">
              <span className="size-1.5 rounded-full bg-foreground/15" />
              <span className="size-1.5 rounded-full bg-foreground/15" />
              <span className="size-1.5 rounded-full bg-foreground/15" />
              <span className="ml-1.5 truncate rounded bg-foreground/[0.06] px-2 py-0.5 font-mono text-[11px] leading-none text-muted-foreground tabular-nums">
                {server.port ? `:${server.port}` : server.name}
              </span>
            </div>
            <div className="flex flex-1 flex-col justify-center gap-2.5 px-[12%] py-3">
              <div className="h-2.5 w-2/5 rounded-full bg-foreground/20" />
              <div className="grid grid-cols-3 gap-2">
                <div className="col-span-2 h-10 rounded-[6px] bg-foreground/[0.06]" />
                <div className="h-10 rounded-[6px] bg-foreground/[0.06]" />
              </div>
              <div className="h-2 w-3/4 rounded-full bg-foreground/10" />
            </div>
          </div>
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

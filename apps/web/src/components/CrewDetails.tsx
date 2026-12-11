import { PanelLeftIcon } from 'lucide-react'
import { Button } from '@dorks/ui/button'
import { BAR_BUTTON } from './PreviewBrowser'
import type { DorkView } from './SessionChat'
import { DorkProfile } from './DorkProfile'
import { Tip } from './Tip'

/**
 * A worker the dork's thread asked to open (a crew line in its chat), by dork. The desktop opens a worker as its own chat (its
 * sidebar row does the same); this queue is the phone's way in, which keeps its own crew view.
 */
const askedWorker = new Map<string, string>()

/** Asks to open a worker of a dork (docs/crew.md). */
export function requestWorker(dorkId: string, workerId: string) {
  askedWorker.set(dorkId, workerId)
}

/**
 * A dork's details (docs/crew.md): one panel, no tabs, beside its thread in the same card. Top to bottom: what it runs on (model,
 * usage), its routines and what it set up for itself. Its workers are not listed here (the sidebar lists them under the dork's ball), nor
 * are their pull requests: a PR reaches the owner as a ready-to-merge card in the chat. Narrower than Chat details (layout.tsx).
 */
export function CrewDetails({ dork, onClose, onAsk }: { dork: DorkView; onClose?: () => void; onAsk?: (text: string) => void }) {
  return (
    <aside aria-label="Dork details" data-details-panel data-dork-details className="relative flex h-full min-h-0 min-w-0 flex-col border-l border-border [--details-edge:10px] [--details-text:18px]">
      {/* No bar: the window drags by the panel's top strip, and its hide button floats at the top right. */}
      <div data-tauri-drag-region className="absolute inset-x-0 top-0 h-5" />
      {onClose && (
        <Tip label="Hide dork details">
          <Button variant="ghost" size="icon-sm" className={`absolute top-2.5 right-(--details-edge) z-10 ${BAR_BUTTON} size-7!`} aria-label="Hide dork details" onClick={onClose}>
            <PanelLeftIcon className="rotate-180" />
          </Button>
        </Tip>
      )}
      <DorkProfile dork={dork} onAsk={onAsk} />
    </aside>
  )
}

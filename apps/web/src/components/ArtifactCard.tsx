import { createContext, useContext, useEffect, useState } from 'react'
import { ChevronRightIcon, FileTextIcon, TableIcon } from '@dorks/ui/icons'
import { parseArtifactCard, type Block, type BrainArtifact } from '@dorks/shared'
import { useOptionalDorksClient } from '@dorks/client/react'
import { AgentMarkdown } from './ChatBlock'
import { PanelLoader } from '@dorks/ui/dork-loader'

// A document or table a dork's brain wrote (`artifact_save`, apps/cloud/src/runtime/brainArtifacts.ts), as a card in its thread: what it
// is, its title and its first words. It opens in the dork's details as a tab of its own (the side panel Jasper and Productboard open a
// generated doc in); where there are no details (a phone), it opens in place, under the card.

type ToolBlock = Extract<Block, { kind: 'tool' }>

/** The dork whose thread this is, and how to open one of its artifacts in its details (absent: no details to open it in). */
export const OpenArtifact = createContext<{ dorkId: string; open?: (artifactId: string) => void } | undefined>(undefined)

const KIND = { doc: 'Document', table: 'Table' } as const

export function ArtifactCard({ block }: { block: ToolBlock }) {
  const card = parseArtifactCard(block.input)
  const where = useContext(OpenArtifact)
  const [inPlace, setInPlace] = useState(false)
  if (!card) return null
  const Icon = card.kind === 'table' ? TableIcon : FileTextIcon
  const open = where?.open ? () => where.open!(card.id) : where ? () => setInPlace((v) => !v) : undefined
  const body = (
    <>
      <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-[8px] bg-muted text-muted-foreground">
        <Icon className="size-4" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm font-medium text-foreground">{card.title}</span>
        <span className="truncate text-xs text-muted-foreground">
          {KIND[card.kind]}
          {card.summary ? ` · ${card.summary}` : ''}
        </span>
      </span>
      {open && <ChevronRightIcon aria-hidden className={`size-4 shrink-0 text-muted-foreground transition-transform ${inPlace ? 'rotate-90' : ''}`} />}
    </>
  )
  const className = 'flex w-80 max-w-[80%] min-w-0 items-center gap-3 rounded-[12px] border border-border bg-background px-3 py-2.5 text-left outline-none'
  return (
    <div className="flex w-full min-w-0 flex-col items-start gap-1.5" data-testid="artifact-card">
      {open ? (
        <button type="button" aria-expanded={where?.open ? undefined : inPlace} className={`${className} hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/30`} onClick={open}>
          {body}
        </button>
      ) : (
        <div className={className}>{body}</div>
      )}
      {inPlace && where && (
        <div className="w-full max-w-full min-w-0 rounded-[12px] border border-border bg-background px-4 py-3">
          <ArtifactView dorkId={where.dorkId} artifactId={card.id} />
        </div>
      )}
    </div>
  )
}

/** An artifact's text, read once from the server. */
export function ArtifactView({ dorkId, artifactId, className }: { dorkId: string; artifactId: string; className?: string }) {
  const client = useOptionalDorksClient()
  const [state, setState] = useState<{ artifact?: BrainArtifact; error?: string }>({})
  useEffect(() => {
    if (!client) return
    let live = true
    setState({})
    client.actions.readArtifact(dorkId, artifactId).then(
      (artifact) => live && setState({ artifact }),
      (e: unknown) => live && setState({ error: e instanceof Error ? e.message : 'Could not load it' }),
    )
    return () => {
      live = false
    }
  }, [client, dorkId, artifactId])
  if (state.error) return <p className="text-sm text-destructive">{state.error}</p>
  if (!state.artifact) return <PanelLoader label="Loading artifact" className={className} />
  return (
    <div data-selectable className={className}>
      <AgentMarkdown>{state.artifact.content}</AgentMarkdown>
    </div>
  )
}

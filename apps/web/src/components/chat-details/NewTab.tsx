import { SessionImage } from '../SessionImage'
import { useRef, useState, type ReactNode } from 'react'
import { AppWindowIcon, FileIcon, MessageSquareIcon, PlusIcon, SearchIcon, SmartphoneIcon } from '@dorks/ui/icons'
import type { SideChatSummary } from '@dorks/shared'
import { Button } from '@dorks/ui/button'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@dorks/ui/input-group'
import { EmptyState } from '../EmptyState'
import { ImageLightbox, ImageTrigger, type LightboxImage } from '../ImageLightbox'
import type { SimulatorDevice } from '../IosSimulatorView'
import { port, type PreviewServer } from '../PreviewBrowser'
import { Stat } from '../PullRequestPanel'
import { PrIcon } from '../PrStatus'
import { PanelScroll } from '../TopFade'
import type { IndexPr } from './prStack'
import type { Artifact } from './types'

/** A 30px row in the New tab: an icon and a label, the hover fill of the bar's buttons. */
const INDEX_ROW =
  'flex h-[30px] w-full items-center gap-2 rounded-(--control-radius) px-2 text-left text-sm transition-colors hover:bg-foreground/[0.04] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:text-muted-foreground'

/**
 * A New tab: an index of what the session holds. A search box filters the pull requests, artifacts and panels below by name; each
 * opens in this tab's place. Sections with nothing in them are left out.
 */
export function NewTab<P extends string>({
  prs,
  sideChats,
  onNewSideChat,
  onOpenSideChat,
  artifacts,
  previews,
  simulators = [],
  panels,
  panelLabel,
  panelIcon,
  onOpen,
  onOpenPreview,
  onOpenSimulator,
}: {
  prs: IndexPr[]
  sideChats?: SideChatSummary[]
  onNewSideChat?: () => void
  onOpenSideChat?: (id: string) => void
  artifacts: Artifact[]
  previews: PreviewServer[]
  /** Booted local iOS Simulators, each listed as its own row. */ simulators?: SimulatorDevice[]
  /** The panels to list under Tools (without those another section already lists, such as the local diff once PRs have rows). */ panels: P[]
  panelLabel: (p: P) => string
  panelIcon: (p: P) => ReactNode
  onOpen: (target: P | `pr:${string}`) => void
  onOpenPreview: (server: PreviewServer) => void
  onOpenSimulator?: (udid: string) => void
}) {
  const [query, setQuery] = useState('')
  const q = query.trim().toLowerCase()
  const match = (...names: (string | undefined)[]) => !q || names.some((n) => n?.toLowerCase().includes(q))
  const manyRepos = new Set(prs.map((p) => p.repo)).size > 1
  const shownPrs = prs.filter((p) => match(p.title, p.repo, p.number ? `#${p.number}` : undefined))
  const shownPreviews = previews.filter((s) => match(s.name))
  const shownSimulators = simulators.filter((s) => match(s.name, s.runtime, 'iphone', 'ios', 'simulator'))
  const shownArtifacts = artifacts.filter((a) => (a.src || a.href) && match(a.name, a.type))
  const shownPanels = panels.filter((p) => match(panelLabel(p)))
  const images: LightboxImage[] = artifacts
    .filter((a) => a.src)
    .map((a) => ({ id: a.id, src: a.src!, thumb: a.thumb, alt: a.name, caption: a.name, width: a.width, height: a.height, imageId: a.imageId }))
  const showNewSideChat = sideChats !== undefined && match('New side chat')
  const shownSideChats = sideChats?.filter((chat) => match(chat.title, 'side chat')) ?? []
  const nothing = shownPrs.length + shownPreviews.length + shownSimulators.length + shownArtifacts.length + shownPanels.length === 0 && !showNewSideChat && !shownSideChats.length
  // The index sits centred a little above the middle (32px more room below it than above) and, as it grows, rises until it meets
  // the top padding, then scrolls. While searching its top stays where the unfiltered index put it, so the search box holds still
  // as rows filter out or the empty state replaces them.
  const indexRef = useRef<HTMLDivElement>(null)
  const [unfilteredTop, setUnfilteredTop] = useState(0)
  const search = (value: string) => {
    if (!q && value.trim() && indexRef.current) setUnfilteredTop(parseFloat(getComputedStyle(indexRef.current).marginTop) || 0)
    setQuery(value)
  }
  return (
    <PanelScroll>
      <div className="mx-auto flex min-h-full w-full max-w-[420px] flex-col px-5 pt-[calc(var(--bar)+56px)] pb-22">
        <div ref={indexRef} className="my-auto flex flex-col gap-6" style={q ? { marginTop: unfilteredTop } : undefined}>
          <InputGroup className="h-[30px] rounded-(--control-radius) border-border bg-transparent dark:bg-transparent">
            <InputGroupAddon className="pl-2">
              <SearchIcon className="size-3.5" />
            </InputGroupAddon>
            <InputGroupInput
              autoFocus
              aria-label="Search pull requests, artifacts and tools"
              placeholder="Search PRs, artifacts and tools"
              value={query}
              onChange={(e) => search(e.currentTarget.value)}
              className="text-sm"
            />
          </InputGroup>
          {nothing && (
            <EmptyState face="curious" title="No matching tabs">
              {q && (
                <Button size="sm" variant="outline" onClick={() => setQuery('')}>
                  Clear search
                </Button>
              )}
            </EmptyState>
          )}
          {(showNewSideChat || shownSideChats.length > 0) && (
            <IndexSection title="Side chats">
              {showNewSideChat && (
                <li>
                  <button type="button" className={INDEX_ROW} onClick={onNewSideChat}>
                    <PlusIcon />
                    New side chat
                  </button>
                </li>
              )}
              {shownSideChats.map((chat) => (
                <li key={chat.id}>
                  <button type="button" className={INDEX_ROW} onClick={() => onOpenSideChat?.(chat.id)}>
                    <MessageSquareIcon />
                    <span className="truncate">{chat.title}</span>
                  </button>
                </li>
              ))}
            </IndexSection>
          )}
          {shownPrs.length > 0 && (
            <IndexSection title="Pull requests">
              {shownPrs.map((p, i) => (
                <li key={p.url} className="relative">
                  {!q && <TreeGuides prs={shownPrs} at={i} />}
                  <PrRow pr={p} showRepo={manyRepos} indent={!q} onOpen={() => onOpen(`pr:${p.url}`)} />
                </li>
              ))}
            </IndexSection>
          )}
          {shownSimulators.length > 0 && (
            <IndexSection title="Simulators">
              {shownSimulators.map((sim) => (
                <li key={sim.udid}>
                  <button type="button" className={INDEX_ROW} onClick={() => onOpenSimulator?.(sim.udid)}>
                    <SmartphoneIcon />
                    <span className="min-w-0 flex-1 truncate">{sim.name}</span>
                    <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
                      <span aria-hidden className="size-1.5 rounded-full bg-emerald-500" />
                      {sim.runtime}
                    </span>
                  </button>
                </li>
              ))}
            </IndexSection>
          )}
          {shownPanels.length > 0 && (
            <IndexSection title="Tools">
              {shownPanels.map((p) => (
                <li key={p}>
                  <button type="button" className={INDEX_ROW} onClick={() => onOpen(p)}>
                    {panelIcon(p)}
                    <span className="truncate">{panelLabel(p)}</span>
                  </button>
                </li>
              ))}
            </IndexSection>
          )}
          {shownPreviews.length + shownArtifacts.length > 0 && (
            <ImageLightbox images={images} label="Artifacts">
              <IndexSection title="Artifacts">
                {shownPreviews.map((s) => (
                  <li key={s.url}>
                    <button type="button" className={INDEX_ROW} onClick={() => onOpenPreview(s)}>
                      <AppWindowIcon />
                      <span className="min-w-0 flex-1 truncate">{s.name}</span>
                      <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
                        <span aria-hidden className="size-1.5 rounded-full bg-emerald-500" />
                        {s.port ? `:${s.port}` : port(s.url)}
                      </span>
                    </button>
                  </li>
                ))}
                {shownArtifacts.map((a) => {
                  const index = images.findIndex((i) => i.id === a.id)
                  const meta = <span className="shrink-0 text-xs text-muted-foreground">{a.type}</span>
                  return (
                    <li key={a.id}>
                      {index >= 0 ? (
                        <ImageTrigger index={index} className={`${INDEX_ROW} cursor-zoom-in`} aria-label={`Open ${a.name}`}>
                          {({ imageRef, morphRef }) => (
                            <>
                              <SessionImage
                                ref={(node) => {
                                  imageRef(node)
                                  morphRef(node)
                                }}
                                src={a.thumb ?? a.src}
                                alt=""
                                loading="lazy"
                                decoding="async"
                                className="size-3.5 shrink-0 rounded-[2px] object-cover outline-1 -outline-offset-1 outline-foreground/15"
                              />
                              <span className="min-w-0 flex-1 truncate">{a.name}</span>
                              {meta}
                            </>
                          )}
                        </ImageTrigger>
                      ) : a.href ? (
                        <a className={INDEX_ROW} href={a.href} target="_blank" rel="noreferrer">
                          <FileIcon />
                          <span className="min-w-0 flex-1 truncate">{a.name}</span>
                          {meta}
                        </a>
                      ) : null}
                    </li>
                  )
                })}
              </IndexSection>
            </ImageLightbox>
          )}
        </div>
      </div>
    </PanelScroll>
  )
}

/** A pull request on one row: its state icon, title, number (with the repo when the session's PRs span several) and diff stats.
 * A stacked PR is indented under the PR whose branch it builds on (not while searching, when its parent may be filtered out). */
function PrRow({ pr: p, showRepo, indent, onOpen }: { pr: IndexPr; showRepo: boolean; indent: boolean; onOpen: () => void }) {
  const ref = p.number ? `${showRepo && p.repo ? p.repo : ''}#${p.number}` : p.repo
  const depth = indent ? Math.min(p.depth, MAX_DEPTH) : 0
  return (
    <button type="button" className={INDEX_ROW} style={depth ? { paddingLeft: `${8 + depth * INDENT}px` } : undefined} onClick={onOpen}>
      <PrIcon state={p.state} draft={p.draft} />
      <span className="min-w-0 flex-1 truncate">{p.title}</span>
      <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
        {ref}
        {p.additions !== undefined && <Stat additions={p.additions} deletions={p.deletions ?? 0} />}
      </span>
    </button>
  )
}

/** Indent per stack level and the x of a level's icon centre, matching PrRow's padding (8px) and its 14px icon. */
const INDENT = 18
const MAX_DEPTH = 4
const iconCenter = (level: number) => 8 + level * INDENT + 7

/**
 * The tree lines left of a stacked PR's icon: an elbow from its parent's icon into its own, and the vertical runs of ancestors
 * whose later children are still below.
 */
function TreeGuides({ prs, at }: { prs: IndexPr[]; at: number }) {
  const depth = Math.min(prs[at].depth, MAX_DEPTH)
  if (!depth) return null
  const hasLaterSibling = (j: number) => prs.slice(j + 1).some((o) => o.parent === prs[j].parent)
  // The row's ancestor at each depth, walking up the list.
  const chain: number[] = [at]
  for (let j = at - 1; j >= 0 && prs[chain[0]].depth > 1; j--) if (prs[j].url === prs[chain[0]].parent) chain.unshift(j)
  const line = 'pointer-events-none absolute border-foreground/20'
  const fromParent = prs[at - 1]?.url === prs[at].parent
  return (
    <span aria-hidden>
      {chain.slice(0, -1).map((j) => {
        const level = Math.min(prs[j].depth, MAX_DEPTH)
        return level > 0 && hasLaterSibling(j) ? <span key={j} className={`${line} top-0 bottom-0 border-l`} style={{ left: iconCenter(level - 1) }} /> : null
      })}
      {/* Up into the parent's icon when the parent is the row above, else on from the sibling line that runs through it. */}
      <span
        className={`${line} ${fromParent ? '-top-1.5' : 'top-0'} ${hasLaterSibling(at) ? 'bottom-0' : `${fromParent ? 'h-[21px]' : 'h-[15px]'} rounded-bl-[5px] border-b`} border-l`}
        style={hasLaterSibling(at) ? { left: iconCenter(depth - 1) } : { left: iconCenter(depth - 1), width: depth * INDENT + 8 - iconCenter(depth - 1) - 3 }}
      />
      {hasLaterSibling(at) && <span className={`${line} top-[14px] h-px border-t`} style={{ left: iconCenter(depth - 1) + 1, width: depth * INDENT + 8 - iconCenter(depth - 1) - 4 }} />}
    </span>
  )
}

function IndexSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-2">
      <h3 className="px-2 text-sm font-normal text-muted-foreground">{title}</h3>
      <ul className="flex flex-col">{children}</ul>
    </section>
  )
}

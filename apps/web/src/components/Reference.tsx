import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactElement, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import { BookMarkedIcon, GlobeIcon } from 'lucide-react'
import type { Dork } from '@dorks/client'
import { useOptionalDorksClient } from '@dorks/client/react'
import { githubReferenceLabel, linkReferenceLabel, parseReference, type GithubMention, type Reference as Ref } from '@dorks/shared'
import { isRosterRuntime, ROSTER_RUNTIME_INFO, workerModelLabel } from '@dorks/shared/roster'
import { DORK_ICON_LABEL, dorkIconState } from './DorkIcon'
import { WorkerFace } from './DorkFace'
import { prStatus } from './PrStatus'
import { Tip } from './Tip'
import { faceSeedOf } from '../lib/faceSeed'

// An inline reference (@dorks/shared references.ts): a worker, a GitHub pull request or issue, or any other web link named in a
// sentence. All three are one quiet chip: a small icon, then the words a little dimmer than the text around them, on the text's own
// baseline, wrapping with the sentence, underlined only on hover and focus. A dork's messages, a worker's and your own bubbles draw
// them the same (the colour is the surrounding text's, so it reads on a coloured bubble too).

/** Opens one of the dork's workers beside the chat; without it a worker reference links to the worker's own page. */
export const OpenSession = createContext<((id: string) => void) | undefined>(undefined)

/**
 * Opens a pull request where the app shows one (its tab in Chat details; from a dork's thread, in the chat of the worker that has it).
 * `worker`: the crew's worker that opened or follows it. False when it cannot here: the link then opens on GitHub.
 */
export const OpenPullRequest = createContext<((pr: { url: string; worker?: string }) => boolean) | undefined>(undefined)

/** The repositories the thread works in (owner/name): a pull request there reads `#981`, one elsewhere `owner/repo#981`. */
export const ReferenceRepos = createContext<readonly string[]>([])

type Store<T> = { subscribe: (fn: () => void) => () => void; getSnapshot: () => { data?: T } }
const noSubscribe = () => () => {}

/** A query's data from this client's store, live; undefined outside the app (design demos) or before it loads. */
function useQueryData<T>(store: Store<T> | undefined): T | undefined {
  const read = () => store?.getSnapshot().data
  return useSyncExternalStore(store?.subscribe ?? noSubscribe, read, read)
}

const NO_REPOS: readonly string[] = []

/** Gives a thread's references its repositories: the chat's own and its workers'. */
export function ReferenceHome({ dorkId, repo, children }: { dorkId: string; repo?: string; children: ReactNode }) {
  const dorks = useQueryData<Dork[]>(useOptionalDorksClient()?.dorks())
  const repos = [...new Set([repo, ...(dorks ?? []).filter((d) => d.parentId === dorkId).map((d) => d.repo)].filter((r): r is string => !!r && r.includes('/')))]
  const key = repos.join(' ')
  // The same array while the repositories are the same, so the thread's references are not redrawn when the list is read again.
  const [held, setHeld] = useState(repos)
  if (held.join(' ') !== key) setHeld(repos)
  return <ReferenceRepos.Provider value={held.length ? held : NO_REPOS}>{children}</ReferenceRepos.Provider>
}

const CHIP =
  'inline cursor-pointer rounded-[3px] text-left wrap-anywhere text-[color-mix(in_oklab,currentColor_72%,transparent)] no-underline decoration-current/50 underline-offset-2 outline-none hover:underline focus-visible:underline'
/** An icon in the line: as tall as the text, sitting on its baseline. */
const ICON = 'mr-[0.3em] inline-block size-[1.05em] shrink-0 align-[-0.16em]'

/** The icon and the words. The icon never ends a line on its own: it is tied to the first letter, and the rest wraps as text does. */
function Words({ icon, text }: { icon: ReactNode; text: string }) {
  const first = Array.from(text)[0] ?? ''
  return (
    <>
      <span className="whitespace-nowrap">
        {icon}
        {first}
      </span>
      {text.slice(first.length)}
    </>
  )
}

/** What a reference says on hover and focus (the desktop shell shows no native `title`); nothing on the phone, which has no hover. */
function Hover({ label, children }: { label?: string; children: ReactElement }) {
  return label ? <Tip label={<span data-testid="reference-hover">{label}</span>}>{children}</Tip> : children
}

/** The GitHub mark, in the text's colour. */
function GitHubMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden className={className}>
      <path d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z" />
    </svg>
  )
}

/** The newest open pull request of a worker, else its newest. */
const leadPr = (w: Dork) => {
  const prs = w.prs?.length ? w.prs : w.prUrl ? [{ number: Number(/\/pull\/(\d+)/.exec(w.prUrl)?.[1]) || 0, state: w.prState }] : []
  return prs.filter((p) => p.state === 'open').at(-1) ?? prs.at(-1)
}

/**
 * What a worker reference says on hover: what the worker asks of the owner (its question), that it failed, or what it is doing, then
 * its pull request and the model it runs on (with the provider its guide preferred, when that one is not connected: docs/roster.md).
 */
export function workerHover(w: Dork | null | undefined): string | undefined {
  if (!w) return undefined
  const state = dorkIconState(w.state, { attention: w.needsAttention })
  const now = w.needsAttention
    ? `Needs you: ${w.attention?.text || 'it waits on your answer'}`
    : w.state === 'error' && w.error
      ? `Failed: ${w.error}`
      : w.state === 'working' && w.statusNote
        ? `Working: ${w.statusNote}`
        : DORK_ICON_LABEL[state]
  const pr = leadPr(w)
  const prefers = w.rosterPrefers && isRosterRuntime(w.rosterPrefers) ? `your guide prefers ${ROSTER_RUNTIME_INFO[w.rosterPrefers].family}, which isn't connected` : undefined
  const model = workerModelLabel(w.provider, w.model, w.effort)
  return [now, pr?.number ? `#${pr.number}${pr.state ? ` ${prStatus(pr.state).label.toLowerCase()}` : ''}` : undefined, model && prefers ? `${model} (${prefers})` : model].filter(Boolean).join(' · ')
}

/** A worker, by its face (live: working, asleep, needs you, failed) and its title. Opens the worker's chat. */
function WorkerReference({ id, text }: { id: string; text: string }) {
  const open = useContext(OpenSession)
  const w = useQueryData<Dork | null>(useOptionalDorksClient()?.dork(id))
  const state = dorkIconState(w?.state ?? 'idle', { attention: w?.needsAttention })
  const title = (w?.title || text).trim() || 'Worker'
  const words = <Words icon={<WorkerFace id={faceSeedOf({ id, faceSeed: w?.faceSeed })} state={state} size={16} inherit className="mr-[0.3em] align-[-3px]" />} text={title} />
  const attrs = { 'data-testid': 'reference', 'data-kind': 'worker', 'data-attention': w?.needsAttention ? '' : undefined, className: CHIP } as const
  return (
    <Hover label={workerHover(w)}>
      {open ? (
        // An anchor, not a button: a button is one box that cannot wrap, and a long title has to break across lines with the sentence.
        <a
          role="button"
          tabIndex={0}
          {...attrs}
          onClick={() => open(id)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' && e.key !== ' ') return
            e.preventDefault()
            open(id)
          }}
        >
          {words}
        </a>
      ) : (
        <Link to="/dorks" search={{ dork: id }} {...attrs}>
          {words}
        </Link>
      )}
    </Hover>
  )
}

const sameRepo = (a: string | undefined, b: string) => a?.toLowerCase() === b.toLowerCase()

/** A GitHub pull request or issue, by the GitHub mark and its number. Its state, as the crew's workers last saw it, is on hover. */
function GitHubReference({ at, text, inApp }: { at: Extract<Ref, { kind: 'github' }>; text: string; inApp?: boolean }) {
  const home = useContext(ReferenceRepos)
  const openPr = useContext(OpenPullRequest)
  const dorks = useQueryData<Dork[]>(useOptionalDorksClient()?.dorks())
  const full = `${at.owner}/${at.repo}`
  const label = githubReferenceLabel(at, home)
  // A PR one of the workers opened or follows: the server's poller keeps its state.
  const known = at.type === 'pull' ? dorks?.flatMap((d) => d.prs ?? []).find((p) => p.number === at.number && sameRepo(p.repo, full)) : undefined
  // The link's own words, when they say more than the number does.
  const said = text.trim() && !/^(?:[\w.-]+\/[\w.-]+)?#\d+$/.test(text.trim()) && !/^https?:\/\//i.test(text.trim()) ? text.trim() : undefined
  const hover = [`${at.type === 'pull' ? 'Pull request' : 'Issue'} ${full}#${at.number}`, known && prStatus(known.state).label, known?.title ?? said].filter(Boolean).join(' · ')
  return (
    <Hover label={hover}>
      <a
        href={at.url}
        target="_blank"
        rel="noreferrer noopener"
        data-testid="reference"
        data-kind="github"
        data-state={known?.state}
        className={CHIP}
        // A pull request you mentioned opens in the app; ⌘/Ctrl click (or one the app cannot show) still opens GitHub.
        onClick={(e) => {
          if (!inApp || !openPr || at.type !== 'pull' || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return
          const worker = dorks?.find((d) => d.prs?.some((p) => p.number === at.number && sameRepo(p.repo, full)))?.id
          if (openPr({ url: known?.url ?? at.url, ...(worker ? { worker } : {}) })) e.preventDefault()
        }}
      >
        <Words icon={<GitHubMark className={ICON} />} text={label} />
      </a>
    </Hover>
  )
}

/**
 * A site's icon as Dorks keeps it (the link card of the site's front page, GET /api/links: apps/cloud linkCards.ts), so the viewer
 * never asks the site itself. Undefined until it is read, and when the site has none or the server keeps none.
 */
function useSiteIcon(origin: string): string | undefined {
  const client = useOptionalDorksClient()
  const [icon, setIcon] = useState<{ origin: string; src: string }>()
  useEffect(() => {
    if (!client) return
    let live = true
    client.actions.linkCard(origin + '/').then(
      (card) => live && card.iconId && setIcon({ origin, src: client.actions.imageUrl(card.iconId) }),
      () => {}, // the globe stays
    )
    return () => {
      live = false
    }
  }, [client, origin])
  return icon?.origin === origin ? icon.src : undefined
}

/** Any other web link, by its site's icon (a globe when it has none) and the link's words. */
function LinkReference({ at, text }: { at: Extract<Ref, { kind: 'link' }>; text: string }) {
  const src = useSiteIcon(at.origin)
  const [failed, setFailed] = useState<string>()
  const icon =
    src && failed !== src ? (
      <img src={src} alt="" decoding="async" data-testid="reference-icon" onError={() => setFailed(src)} className={`${ICON} rounded-[3px] object-contain`} />
    ) : (
      <GlobeIcon aria-hidden data-testid="reference-globe" className={ICON} />
    )
  return (
    <a href={at.url} target="_blank" rel="noreferrer noopener" title={at.domain} data-testid="reference" data-kind="link" className={CHIP}>
      <Words icon={icon} text={linkReferenceLabel(text, at.url)} />
    </a>
  )
}

/** A repository, by the repo mark and owner/name. Opens it on GitHub. */
function RepoReference({ repo, url }: { repo: string; url: string }) {
  return (
    <Hover label={`Repository ${repo}`}>
      <a href={url} target="_blank" rel="noreferrer noopener" data-testid="reference" data-kind="repo" className={CHIP}>
        <Words icon={<BookMarkedIcon aria-hidden className={ICON} />} text={repo} />
      </a>
    </Hover>
  )
}

/** A pull request or repository you mentioned from the composer's `@` menu (@dorks/shared prMention, repoMention). */
export function MentionReference({ github }: { github: GithubMention }) {
  if (github.kind === 'repo') return <RepoReference repo={github.repo} url={github.url} />
  const [owner, repo] = github.repo.split('/') as [string, string]
  return <GitHubReference at={{ kind: 'github', type: 'pull', owner, repo, number: github.number, url: github.url }} text="" inApp />
}

/** A link in a message as an inline reference; a target that is none (an anchor, a file) is the link's words. */
export function Reference({ href, text }: { href: string; text: string }) {
  const at = parseReference(href)
  if (!at) return <span className="wrap-anywhere">{text}</span>
  if (at.kind === 'worker') return <WorkerReference id={at.id} text={text} />
  if (at.kind === 'github') return <GitHubReference at={at} text={text} />
  return <LinkReference at={at} text={text} />
}

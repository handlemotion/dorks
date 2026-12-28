import {
  ActivityIcon,
  BookMarkedIcon,
  BotIcon,
  BrainIcon,
  BugIcon,
  ChartColumnIcon,
  CircleHelpIcon,
  CpuIcon,
  DownloadIcon,
  EraserIcon,
  FileIcon,
  FilePlusIcon,
  FoldVerticalIcon,
  FolderPlusIcon,
  GaugeIcon,
  GitPullRequestIcon,
  HistoryIcon,
  ImportIcon,
  LayersIcon,
  LightbulbIcon,
  ListTodoIcon,
  LockIcon,
  MessageCircleQuestionMarkIcon,
  NotebookTextIcon,
  PaletteIcon,
  PencilIcon,
  PlugIcon,
  PuzzleIcon,
  RefreshCwIcon,
  RepeatIcon,
  RocketIcon,
  ScanEyeIcon,
  SettingsIcon,
  ShieldCheckIcon,
  SignalIcon,
  SparklesIcon,
  SquareTerminalIcon,
  StethoscopeIcon,
  TargetIcon,
  WebhookIcon,
  ZapIcon,
  type AppIcon,
} from '@dorks/ui/icons'
import type { AgentCommand } from '@dorks/shared'
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { useBuilds, useDorks, useDorksClient, useGithubRepos, useSkills } from '@dorks/client/react'
import { Command, CommandGroup, CommandItem, CommandList } from '@dorks/ui/command'
import { MENU_POPUP_CLASS } from '@dorks/ui/dropdown-menu'
import { DorkFace, WorkerFace } from './DorkFace'
import { PrIcon } from './PrStatus'
import { caretPoint } from '../lib/caretPoint'
import { crewPeople, crewPrs, orgRepos, repoTarget, typedPr, type MentionPerson, type MentionPr, type MentionTarget } from '../lib/mentionTokens'

// The composer's `/`, `@` and `#` menus (docs/architecture.md, "Mentions"): typing `/` at the start of a message offers the agent's skills
// and commands, typing `@` after a space (or at the start) offers the dorks, the workers of the chat's crew and on its build, and the
// repository's files. A worker or dork goes in as a mention (lib/mentionTokens): the box shows `@title` as a chip, the draft keeps
// `@[title](dork:id)` so the agent reaches it by that id with its dork_* tools (docs/crew.md). After the people come the org's
// repositories, mentioned the same way (`@owner/name`). Typing `#` offers the crew's pull requests, which go in as `@owner/name#12`.
// The menu is small and floats at the caret, the text keeps focus: arrows move, Enter or Tab picks, Escape closes. Picking replaces
// what was typed with `/name `, `@title ` or `@path `.

/** What the composer offers: the agent's commands (or the owner's skills before it has reported any) and a search over the repo's files. */
export interface Mentions {
  commands?: AgentCommand[]
  /** Names of the owner's installed skills: listed under Skills even when the agent does not say where a command comes from. */
  skills?: string[]
  searchFiles?: (query: string) => Promise<string[]>
  /** Who `@` offers to mention: the dorks, then the workers of the chat's crew and on its build (lib/mentionTokens crewPeople). */
  people?: MentionPerson[]
  /** The pull requests `#` offers: the crew's, open first (lib/mentionTokens crewPrs). */
  prs?: MentionPr[]
  /** The repositories `@` offers (owner/name): the chat's and its crew's, its builds', then the GitHub connection's. */
  repos?: string[]
  /** The chat's repository: a typed `#1234` is a pull request there. */
  home?: string
}

/** Providers whose composer `/` menu offers the agent's commands and the owner's installed skills. */
const COMMAND_PROVIDERS = new Set(['claude', 'codex', 'devin', 'antigravity'])

export const offersCommands = (provider: string) => COMMAND_PROVIDERS.has(provider)

/**
 * What a session's composer offers: for agents that report commands and skills (Claude, Codex, Devin, Antigravity), the commands its
 * agent reported or the owner's installed skills until it has, plus its session's files. Other agents get the files only. A new session
 * has no files to search yet.
 */
export function useMentions(provider: string, dorkId?: string, commands?: AgentCommand[], buildId?: string | null): Mentions {
  const { actions } = useDorksClient()
  const installed = useSkills()
  const dorks = useDorks()
  const searchFiles = useCallback((q: string) => actions.searchFiles(dorkId!, q), [actions, dorkId])
  const people = useMemo(() => crewPeople(dorks ?? [], dorkId, buildId), [dorks, dorkId, buildId])
  const builds = useBuilds()
  const connected = useGithubRepos()?.repos
  const prs = useMemo(() => crewPrs(dorks ?? [], dorkId), [dorks, dorkId])
  const repos = useMemo(() => orgRepos(dorks ?? [], dorkId, builds, connected), [dorks, dorkId, builds, connected])
  const home = repos[0]
  return useMemo(() => {
    const skills = (installed ?? []).map((s) => s.name)
    const offered = commands?.length ? commands : (installed ?? []).map((s) => ({ name: s.name, description: s.description }))
    return {
      ...(offersCommands(provider) ? { commands: offered, skills } : {}),
      ...(dorkId ? { searchFiles } : {}),
      ...(people.length ? { people } : {}),
      prs,
      repos,
      ...(home ? { home } : {}),
    }
  }, [provider, dorkId, commands, installed, searchFiles, people, prs, repos, home])
}

/** `inline`: a `/` after the first word, where only skills apply (a command runs only as the message's first word). */
type Trigger = { kind: 'command' | 'file' | 'pr'; start: number; query: string; inline?: boolean }

/** The `/`, `@` or `#` token the caret is in, if any: `/` as the message's first word offers commands and skills, later skills only; `@` and `#` anywhere (`##` is a heading). */
export function triggerAt(text: string, caret: number): Trigger | null {
  let start = caret
  while (start > 0 && !/\s/.test(text[start - 1]!)) start--
  const token = text.slice(start, caret)
  if (token.startsWith('@')) return { kind: 'file', start, query: token.slice(1) }
  if (token.startsWith('#') && token[1] !== '#') return { kind: 'pr', start, query: token.slice(1) }
  if (token.startsWith('/') && !token.slice(1).includes('/')) return { kind: 'command', start, query: token.slice(1), ...(text.slice(0, start).trim() ? { inline: true } : {}) }
  return null
}

/** Where a command comes from, as Claude Code writes it at the end of its description: `(user)`, `(project)`, a plugin's name. */
const SOURCE = /\s*\((user|project|managed|plugin[^)]*)\)$/
const isSkill = (c: AgentCommand, skills: Set<string>) => skills.has(c.name) || SOURCE.test(c.description ?? '')
const describe = (c: AgentCommand) => (c.description ?? '').replace(SOURCE, '')

/** Commands matching `query`: name prefix, then name, then description; each kind in the agent's own order. */
function matchCommands(commands: AgentCommand[], query: string) {
  const q = query.toLowerCase()
  if (!q) return commands
  const rank = (c: AgentCommand) => (c.name.toLowerCase().startsWith(q) ? 0 : c.name.toLowerCase().includes(q) ? 1 : describe(c).toLowerCase().includes(q) ? 2 : -1)
  return commands
    .map((c, i) => ({ c, r: rank(c), i }))
    .filter((x) => x.r >= 0)
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.c)
}

type Group = 'Skills' | 'Commands' | 'Dorks' | 'Workers' | 'Pull requests' | 'Repos' | 'Files'
/** A row. `target`: what a pick mentions (the draft keeps its id or address); `label`: a pull request's title; `state`: its state. */
type Item = { value: string; insert: string; group: Group; name: string; detail: string; seed?: string; target?: MentionTarget; label?: string; state?: MentionPr['state'] }

/** Rows per section before anything is typed after the `@`: all the sections fit at once, and typing reaches the rest. */
const IDLE_ROWS = 2

/** The dorks and workers whose name (or a worker's repository) matches: a name prefix, a word in the name, then anywhere; at most 6 of each (2 with nothing typed). */
export function peopleItems(people: readonly MentionPerson[], query: string): Item[] {
  const q = query.toLowerCase()
  const rank = (p: MentionPerson) => {
    const name = p.title.toLowerCase()
    if (!q || name.startsWith(q)) return 0
    if (name.split(/\s+/).some((w) => w.startsWith(q))) return 1
    return name.includes(q) || !!p.detail?.toLowerCase().includes(q) ? 2 : -1
  }
  const ranked = people
    .map((p, i) => ({ p, r: rank(p), i }))
    .filter((x) => x.r >= 0)
    .sort((a, b) => a.r - b.r || a.i - b.i)
  const of = (kind: MentionPerson['kind']) =>
    ranked
      .filter((x) => x.p.kind === kind)
      .slice(0, q ? 6 : IDLE_ROWS)
      .map(({ p }): Item => ({
        value: `${kind}:${p.id}`,
        insert: `@${p.title}`,
        group: kind === 'dork' ? 'Dorks' : 'Workers',
        name: p.title,
        detail: p.detail ?? '',
        seed: p.seed,
        target: { id: p.id, title: p.title },
      }))
  return [...of('dork'), ...of('worker')]
}

/** At most this many repositories show for a query (IDLE_ROWS with none). */
const REPO_ROWS = 4
/** At most this many pull requests show: they have the `#` menu to themselves. */
const PR_ROWS = 6

/** Ranked matches: the best rank first, then the list's own order; -1 leaves one out. */
const ranked = <T,>(list: readonly T[], rank: (t: T) => number) =>
  list
    .map((t, i) => ({ t, r: rank(t), i }))
    .filter((x) => x.r >= 0)
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.t)

const shortRepo = (repo: string) => repo.slice(repo.indexOf('/') + 1)

/**
 * What `#` offers for a query: the pull requests matching it by number, a word of the title, branch or repository. A typed number
 * (`#12`), `#owner/name#12` or a PR address pasted after the `#` comes first, listed or not.
 */
export function prItems(prs: readonly MentionPr[], query: string, home?: string): Item[] {
  const q = query.toLowerCase()
  const rank = (p: MentionPr) => {
    if (!q || String(p.number).startsWith(q) || p.title.toLowerCase() === q) return 0
    const name = p.name?.toLowerCase() ?? ''
    if (name.split(/\s+/).some((w) => w.startsWith(q))) return 1
    return name.includes(q) || !!p.branch?.toLowerCase().includes(q) || p.title.toLowerCase().includes(q) ? 2 : -1
  }
  const typed = typedPr(query, home)
  // The listed one (its state and title) when the menu has it, else as typed.
  const named = typed && (prs.find((p) => p.url === typed.url) ?? typed)
  return [...(named ? [named] : []), ...ranked(prs, rank).filter((p) => p !== named)].slice(0, PR_ROWS).map((p) => ({
    value: `pr:${p.url}`,
    insert: `@${p.title}`,
    group: 'Pull requests',
    name: `#${p.number}`,
    label: p.name ?? '',
    detail: shortRepo(p.repo),
    target: { id: p.id, title: p.title, url: p.url },
    ...(p.state ? { state: p.state } : {}),
  }))
}

/** The repositories matching what was typed: by name, then anywhere in owner/name. */
export function repoItems(repos: readonly string[], query: string): Item[] {
  const q = query.toLowerCase()
  return ranked(repos, (r) => (!q || shortRepo(r).toLowerCase().startsWith(q) ? 0 : r.toLowerCase().includes(q) ? 1 : -1))
    .slice(0, q ? REPO_ROWS : IDLE_ROWS)
    .map((r) => ({ value: `repo:${r}`, insert: `@${r}`, group: 'Repos', name: r, detail: '', target: repoTarget(r) }))
}

const fileItems = (files: string[]): Item[] =>
  files.map((p) => {
    const slash = p.lastIndexOf('/')
    return { value: `file:${p}`, insert: `@${p}`, group: 'Files', name: p.slice(slash + 1), detail: slash > 0 ? p.slice(0, slash) : '' }
  })

/** What `@` offers for a query: the dorks and workers, the repositories, then the files. */
function mentionItems(mentions: Mentions | undefined, query: string, files: string[]): Item[] {
  const { people = [], repos = [] } = mentions ?? {}
  return [...peopleItems(people, query), ...repoItems(repos, query), ...fileItems(files)]
}

/** Skills first, then the other commands (none `inline`). */
function commandItems(commands: AgentCommand[], query: string, skills: Set<string>, inline = false): Item[] {
  const matched = matchCommands(commands, query).slice(0, 100)
  const toItem = (c: AgentCommand, group: Item['group']): Item => ({ value: `cmd:${c.name}`, insert: `/${c.name}`, group, name: `/${c.name}`, detail: describe(c) })
  const commandsToo = inline ? [] : matched.filter((c) => !isSkill(c, skills)).map((c) => toItem(c, 'Commands'))
  return [...matched.filter((c) => isSkill(c, skills)).map((c) => toItem(c, 'Skills')), ...commandsToo]
}

/** The rows for the token at the caret. */
function triggerItems(trigger: Trigger, mentions: Mentions | undefined, files: string[], skills: Set<string>): Item[] {
  if (trigger.kind === 'file') return mentionItems(mentions, trigger.query, files)
  if (trigger.kind === 'pr') return prItems(mentions?.prs ?? [], trigger.query, mentions?.home)
  return commandItems(mentions?.commands ?? [], trigger.query, skills, trigger.inline)
}

/** The files matching the query, fetched as it changes; the previous answer stays shown until the next one lands. */
function useFileMatches(search: Mentions['searchFiles'], query: string | null) {
  const [files, setFiles] = useState<{ query: string; files: string[] } | null>(null)
  useEffect(() => {
    if (query === null || !search) return
    let live = true
    const t = setTimeout(() => {
      search(query).then(
        (found) => live && setFiles({ query, files: found }),
        () => live && setFiles({ query, files: [] }),
      )
    }, 60)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [search, query])
  return { files: query === null ? [] : (files?.files ?? []), settled: query !== null && files?.query === query }
}

/**
 * Whether an open menu shows: rows, or No matches once there is an answer. A file search still on its way shows the last rows; a `/`
 * mid-message with no skill to match stays quiet, as it is more likely a path or an `and/or` than a skill. A `#` stays quiet too: it may be a color or a tag.
 */
function menuShown(trigger: Trigger | null, rows: number, settled: boolean) {
  if (rows > 0) return true
  if (trigger?.kind === 'pr') return false
  return trigger?.kind === 'command' ? !trigger.inline : settled
}

/** A token's identity, so a menu closed with Escape stays closed while the caret is in the same token. */
const keyOf = (t: Trigger | null) => (t ? `${t.kind}:${t.start}` : null)

/** The trigger at the caret when there is something to offer for it: files need a search, `/` needs commands, `#` a pull request or a repository to number one in. */
function offeredTrigger(text: string, caret: number | null, mentions?: Mentions): Trigger | null {
  const found = caret === null ? null : triggerAt(text, Math.min(caret, text.length))
  if (!found) return null
  const mentionable = !!mentions?.searchFiles || !!mentions?.people?.length || !!mentions?.repos?.length
  const offered = { file: mentionable, pr: !!mentions?.prs?.length || !!mentions?.home, command: !!mentions?.commands?.length }
  return offered[found.kind] ? found : null
}

/** The text with the typed token replaced by the picked item and one space after it, and where the caret goes. */
function insertItem(text: string, caret: number | null, trigger: Trigger, item: Item) {
  // The whole token is replaced, up to the next space, even when the caret sits inside it.
  let end = Math.min(caret ?? text.length, text.length)
  while (end < text.length && !/\s/.test(text[end]!)) end++
  const rest = text.slice(end)
  const spaced = rest.startsWith(' ')
  const insert = spaced ? item.insert : `${item.insert} `
  return { next: text.slice(0, trigger.start) + insert + rest, at: trigger.start + insert.length + (spaced ? 1 : 0) }
}

/** What a key does while the menu is open: Escape closes it, arrows move, Enter (no modifier) or Tab picks; anything else types. */
function keyAction(e: KeyboardEvent<HTMLTextAreaElement>): 'close' | 'up' | 'down' | 'pick' | null {
  if (e.key === 'Escape') return 'close'
  if (e.key === 'ArrowDown') return 'down'
  if (e.key === 'ArrowUp') return 'up'
  if ((e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey) || (e.key === 'Tab' && !e.shiftKey)) return 'pick'
  return null
}

/**
 * The menu's state for one textarea. `onKeyDown` returns true when it handled the key (the composer then skips its own Enter);
 * `menu` is the element to render above the box, or null.
 */
export function useComposerMenu({
  text,
  setText,
  textRef,
  mentions,
}: {
  text: string
  /** `picked`: the mention a pick put in, so the draft keeps its id or address even when the menu stops offering it. */
  setText: (text: string, picked?: MentionTarget) => void
  textRef: RefObject<HTMLTextAreaElement | null>
  mentions?: Mentions
}) {
  const [caret, setCaret] = useState<number | null>(null)
  const [dismissed, setDismissed] = useState<string | null>(null)
  const [active, setActive] = useState('')
  const listRef = useRef<HTMLDivElement>(null)
  const trigger = offeredTrigger(text, caret, mentions)
  const key = keyOf(trigger)
  const open = !!trigger && key !== dismissed
  const { files, settled } = useFileMatches(mentions?.searchFiles, open && trigger?.kind === 'file' ? trigger.query : null)
  const skills = useMemo(() => new Set(mentions?.skills ?? []), [mentions?.skills])

  const items = useMemo(
    () => (open && trigger ? triggerItems(trigger, mentions, files, skills) : []),
    // `mentions` is one memoized object (useMentions), so it changes only when what it offers does.
    [open, trigger?.kind, trigger?.query, trigger?.inline, files, mentions, skills],
  )

  // The first row is active whenever the list changes under it.
  const current = items.find((i) => i.value === active) ?? items[0]
  useEffect(() => {
    listRef.current?.querySelector('[data-selected=true]')?.scrollIntoView({ block: 'nearest' })
  }, [current?.value])

  const pick = (item: Item) => {
    if (!trigger) return
    const { next, at } = insertItem(text, caret, trigger, item)
    setText(next, item.target)
    setCaret(at)
    setDismissed(keyOf(trigger))
    requestAnimationFrame(() => {
      const el = textRef.current
      // Typing that landed before this frame keeps its caret.
      if (!el || el.value !== next) return
      el.focus()
      el.setSelectionRange(at, at)
    })
  }

  /** Follows the caret: call from the textarea's change, select, click and key-up. */
  const track = () => {
    const el = textRef.current
    if (!el) return
    const at = el.selectionStart === el.selectionEnd ? el.selectionStart : null
    setCaret(at)
    // A dismissed menu comes back once the caret leaves its token.
    if (dismissed && (at === null || keyOf(triggerAt(el.value, at)) !== dismissed)) setDismissed(null)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!shown || e.nativeEvent.isComposing) return false
    const action = keyAction(e)
    if (!action || (action !== 'close' && !items.length)) return false
    e.preventDefault()
    if (action === 'close') setDismissed(key)
    else if (action === 'pick') pick(current ?? items[0]!)
    else {
      const i = current ? items.indexOf(current) : 0
      setActive(items[(i + (action === 'down' ? 1 : items.length - 1)) % items.length]!.value)
    }
    return true
  }

  const listId = useId()
  const shown = open && menuShown(trigger, items.length, settled)
  const menu = shown ? (
    <ComposerMenuList listRef={listRef} id={listId} items={items} active={current?.value ?? ''} setActive={setActive} pick={pick} textRef={textRef} start={trigger!.start} text={text} />
  ) : null
  return {
    menu,
    track,
    /** The text lost focus: the menu closes (a press on the menu itself keeps the focus). */
    blur: () => setCaret(null),
    onKeyDown,
    // The textarea is the combobox the menu belongs to.
    inputProps: { role: 'combobox', 'aria-expanded': !!menu, 'aria-controls': menu ? listId : undefined, 'aria-autocomplete': 'list' as const },
  }
}

/** The menu's width: room for a name and a short detail, never wider than the composer. */
const MENU_WIDTH = 300

type Anchor = { left: number; bottom: number; width: number }

/**
 * Where the menu sits, in px within the composer's form: its bottom edge above the line the typed `@`, `#` or `/` (`start`) is on,
 * its left edge under that character, moved in so it stays inside the form. Measured before paint, again as the text or window changes.
 */
function useCaretAnchor(textRef: RefObject<HTMLTextAreaElement | null>, start: number, text: string) {
  const [anchor, setAnchor] = useState<Anchor | null>(null)
  useLayoutEffect(() => {
    const el = textRef.current
    const box = el?.closest('form') ?? el?.parentElement
    if (!el || !box) return
    const place = () => {
      const form = box.getBoundingClientRect()
      const field = el.getBoundingClientRect()
      const caret = caretPoint(el, start)
      const width = Math.min(MENU_WIDTH, form.width)
      const left = Math.round(Math.max(0, Math.min(field.left - form.left + caret.left - 8, form.width - width)))
      // 20px over the line's top: clear of the field's edge when the caret is on its first line.
      const bottom = Math.round(form.bottom - (field.top + caret.top) + 20)
      setAnchor((a) => (a && a.left === left && a.bottom === bottom && a.width === width ? a : { left, bottom, width }))
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [textRef, start, text])
  return anchor
}

const ROW = 'h-8 gap-2 rounded-[6px] px-2 py-0 font-normal data-selected:bg-foreground/[0.05] transition-none [&>svg]:size-3.5 [&>svg]:shrink-0 [&>svg]:text-muted-foreground'
/** Claude Code's built-in commands by what they do; any other command gets a terminal. Skills are all sparkles, chats all speech bubbles, files all files. */
const COMMAND_ICON: Record<string, AppIcon> = {
  compact: FoldVerticalIcon,
  autocompact: FoldVerticalIcon,
  context: GaugeIcon,
  init: FilePlusIcon,
  clear: EraserIcon,
  model: CpuIcon,
  effort: SignalIcon,
  fast: ZapIcon,
  config: SettingsIcon,
  mcp: PlugIcon,
  usage: ChartColumnIcon,
  cost: ChartColumnIcon,
  'security-review': ShieldCheckIcon,
  review: ScanEyeIcon,
  agents: BotIcon,
  'list-agents': BotIcon,
  memory: BrainIcon,
  rename: PencilIcon,
  resume: HistoryIcon,
  loop: RepeatIcon,
  goal: TargetIcon,
  debug: BugIcon,
  doctor: StethoscopeIcon,
  'skill-doctor': StethoscopeIcon,
  hooks: WebhookIcon,
  permissions: LockIcon,
  'output-style': PaletteIcon,
  color: PaletteIcon,
  export: DownloadIcon,
  import: ImportIcon,
  help: CircleHelpIcon,
  status: ActivityIcon,
  todos: ListTodoIcon,
  'add-dir': FolderPlusIcon,
  'reload-plugins': PuzzleIcon,
  'reload-skills': RefreshCwIcon,
  batch: LayersIcon,
  recap: NotebookTextIcon,
  insights: NotebookTextIcon,
  advisor: LightbulbIcon,
  ship: RocketIcon,
  btw: MessageCircleQuestionMarkIcon,
}
function ItemIcon({ item }: { item: Item }) {
  // A dork's face on its ball, a worker's face alone, as the sidebar draws them.
  if (item.group === 'Dorks') return <WorkerFace state="awake" id={item.seed} size={16} className="shrink-0" />
  if (item.group === 'Workers') return <DorkFace state="awake" seed={item.seed} size={16} className="shrink-0" />
  if (item.group === 'Pull requests') return item.state ? <PrIcon state={item.state} className="size-3.5 shrink-0" /> : <GitPullRequestIcon />
  if (item.group === 'Repos') return <BookMarkedIcon />
  const Icon = item.group === 'Files' ? FileIcon : item.group === 'Skills' ? SparklesIcon : (COMMAND_ICON[item.name.slice(1)] ?? SquareTerminalIcon)
  return <Icon />
}

/** The dropdown look with the focused composer's border, since the menu belongs to the box being typed in. */
const POPUP = MENU_POPUP_CLASS.replace('border-border', 'border-ring')

/** The menu itself: the app's dropdown look (hairline, soft shadow, 32px rows), titled groups, the active row filled. */
function ComposerMenuList({
  listRef,
  id,
  items,
  active,
  setActive,
  pick,
  textRef,
  start,
  text,
}: {
  /** The field and where its `@`, `#` or `/` is: the menu sits there. */
  textRef: RefObject<HTMLTextAreaElement | null>
  start: number
  text: string
  listRef: RefObject<HTMLDivElement | null>
  id: string
  items: Item[]
  active: string
  setActive: (value: string) => void
  pick: (item: Item) => void
}) {
  const anchor = useCaretAnchor(textRef, start, text)
  const groups = (['Skills', 'Commands', 'Dorks', 'Workers', 'Pull requests', 'Repos', 'Files'] as const)
    .map((g) => [g, items.filter((i) => i.group === g)] as const)
    .filter(([, list]) => list.length > 0)
  return (
    // The text keeps focus: a press on the menu must not blur it.
    // At the caret, opening upward: it grows from the line being typed on and never covers it.
    <div data-testid="composer-menu" className={`absolute z-50 ${anchor ? '' : 'invisible'}`} style={anchor ?? undefined} onMouseDown={(e) => e.preventDefault()}>
      <Command shouldFilter={false} value={active} onValueChange={setActive} className={`${POPUP} gap-0 p-0`}>
        <CommandList ref={listRef} id={id} className="max-h-96 p-1">
          {items.length === 0 && <p className="px-2 py-1.5 text-xs text-muted-foreground">No matches</p>}
          {groups.map(([group, list]) => {
            return (
              <CommandGroup key={group} heading={group} className="p-0 **:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:py-1.5 **:[[cmdk-group-heading]]:font-normal">
                {list.map((item) => (
                  <CommandItem key={item.value} value={item.value} onSelect={() => pick(item)} className={ROW}>
                    <ItemIcon item={item} />
                    {item.group === 'Pull requests' ? (
                      // The number, the title taking what is left, the repository's short name.
                      <>
                        <span className="shrink-0 text-muted-foreground tabular-nums">{item.name}</span>
                        <span className="min-w-0 flex-1 truncate">{item.label}</span>
                        <span className="max-w-[35%] shrink-0 truncate text-muted-foreground">{item.detail}</span>
                      </>
                    ) : item.seed || item.group === 'Repos' ? (
                      // A worker's long task gives way to the short name of its dork.
                      <>
                        <span className="min-w-0 flex-1 truncate">{item.name}</span>
                        {item.detail && <span className="max-w-[40%] shrink-0 truncate text-muted-foreground">{item.detail}</span>}
                      </>
                    ) : (
                      <>
                        <span className={`shrink-0 truncate ${group === 'Files' ? 'max-w-[60%]' : 'max-w-[45%]'}`}>{item.name}</span>
                        {item.detail && <span className={`min-w-0 flex-1 truncate text-muted-foreground ${group === 'Files' ? 'font-mono text-xs' : ''}`}>{item.detail}</span>}
                      </>
                    )}
                  </CommandItem>
                ))}
              </CommandGroup>
            )
          })}
        </CommandList>
      </Command>
    </div>
  )
}

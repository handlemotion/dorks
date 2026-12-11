import { toast } from 'sonner'
import { SessionImage } from './SessionImage'
import { BoxIcon, ChevronDownIcon, FolderIcon, LaptopIcon, LoaderCircleIcon, PiIcon, PlusIcon, SquareIcon, StarIcon, XIcon, ZapIcon } from 'lucide-react'
import { Link } from '@tanstack/react-router'
import { modelLabel, PREFERRED_CLAUDE_MODEL, PREFERRED_CODEX_MODEL, type AgentModelChoice } from '@dorks/shared'
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type RefObject, type ReactNode } from 'react'
import { MENU_POPUP_CLASS } from '@dorks/ui/dropdown-menu'
import { Command, CommandEmpty, CommandGroup, CommandItem, CommandMenuInput, CommandList } from '@dorks/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@dorks/ui/popover'
import { Switch } from '@dorks/ui/switch'
import { LOGOS, Logo } from '@dorks/ui/logo'
import { ClaudeAI, CodexLight, GoogleAntigravity, OpenAILight, OpenCodeLight } from '@ridemountainpig/svgl-react'
import { OwnerAvatar, ownerOf, REPO_ITEM } from './RepoAvatar'
import { EnvironmentPicker, type EnvironmentChoice } from './EnvironmentPicker'
import { HERE, LocationMenu, type LocationChoice } from './LocationMenu'
import { MODE_HINTS, type ModeChoice } from './ModeMenu'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from '@dorks/ui/input-group'
import { KeyHints } from './Keys'
import { Tip } from './Tip'
import { ImageLightbox, ImageTrigger } from './ImageLightbox'
import { ReplyBanner, SEND_KEY } from './Reply'
import { useComposerMenu, type Mentions } from './ComposerMenu'
import { addDropZone, dropZoneFor } from '../lib/fileDrop'
import type { Reply } from '../lib/reply'
import { usePhoneThread } from '../phone/context'
import { rememberEffort, startingEffort } from '../lib/effort'
import { PROSE_INPUT } from '@/lib/proseInput'

export type AgentProvider = 'codex' | 'claude' | 'opencode' | 'antigravity' | 'devin' | 'pi'

const AGENT_NAMES: Record<AgentProvider, string> = { claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode', antigravity: 'Antigravity', devin: 'Devin', pi: 'Pi' }

export function ProviderIcon({ provider }: { provider: AgentProvider }) {
  // Each agent's own mark (svgl): Claude, Codex, OpenCode and Antigravity.
  if (provider === 'opencode') return <Logo {...LOGOS.opencode} className="size-3.5 rounded-[2px]" />
  if (provider === 'antigravity') return <Logo {...LOGOS.antigravity} className="size-3.5" />
  if (provider === 'devin') return <Logo {...LOGOS.devin} className="size-3.5 dark:invert" />
  if (provider === 'codex') return <Logo {...LOGOS.codex} className="size-3.5" />
  if (provider === 'pi') return <PiIcon className="size-3.5" />
  return <Logo {...LOGOS.claude} className="size-3.5" />
}

/**
 * The model menu's mark: the agent's own svgl logo in its own colours, so the provider reads at a glance.
 * Lifted 1px and set 8px from the label: the glyphs sit low in their boxes, and 6px crowded the name.
 * OpenCode's logo is a frame on a tile, so only the frame is kept.
 */
function ProviderMark({ provider, model }: { provider: AgentProvider; model?: string }) {
  if (provider === 'devin') return <Logo {...LOGOS.devin} className="me-0.5 size-3.5 shrink-0 dark:invert" />
  if (provider === 'pi') return <PiIcon aria-hidden className="me-0.5 size-3.5 shrink-0 -translate-y-px" />
  const gpt = provider === 'codex' && !!model
  const Mark = provider === 'codex' ? (gpt ? OpenAILight : CodexLight) : provider === 'opencode' ? OpenCodeLight : provider === 'antigravity' ? GoogleAntigravity : ClaudeAI
  return (
    <span aria-hidden className={`me-0.5 flex size-3.5 shrink-0 -translate-y-px ${provider === 'opencode' ? '[&_path:not(:last-child)]:hidden' : ''}`}>
      <Mark className={gpt ? 'size-full scale-150' : 'size-full'} />
    </span>
  )
}

/** The model menu's trigger: the provider's mark and the model name. */
function ModelTriggerLabel({ provider, model, label }: { provider: AgentProvider; model?: string; label: string }) {
  return (
    <>
      <ProviderMark provider={provider} model={model} />
      <span data-testid="model-label" className="truncate">
        {label.replace(/^Claude /, '')}
      </span>
    </>
  )
}

/** Send and Stop use the foreground fill. A disabled Send has a quiet grey fill and a dimmed arrow. */
const MAIN = 'rounded-full bg-foreground text-background hover:bg-foreground/85 [&_svg]:size-3.5 disabled:bg-foreground/[0.08] disabled:text-foreground/35 disabled:opacity-100'
const EFFORT_NAMES: Record<string, string> = { none: 'None', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' }
const DEFAULT = 'default'
/** The model a new session starts on when nothing else is chosen: Opus, the family's current version. */
export const PREFERRED = PREFERRED_CLAUDE_MODEL
/** Opus when the agent offers it; otherwise nothing, and the server starts the session on Opus all the same (DEFAULT_CLAUDE_MODEL). */
export const preferredModel = (choices: readonly AgentModelChoice[]) => (choices.some((c) => c.model === PREFERRED) ? PREFERRED : undefined)
/** Codex's model when a new session names none: the short list's first GPT (Codex lists its models only once a session runs). */
export const CODEX_PREFERRED = PREFERRED_CODEX_MODEL
/** The effort a Claude model starts at (`startingEffort`), from the efforts and resolved id the agent reported for it. */
export const claudeStartingEffort = (choices: readonly AgentModelChoice[], model: string | undefined) => {
  const c = choices.find((x) => x.model === (model ?? DEFAULT))
  return startingEffort('claude', model ?? DEFAULT, c?.efforts ?? [], c?.resolved)
}

/**
 * The Claude model menu's state. `choices` are the models the agent itself reported (the CLI's own list, never one kept here);
 * `model`, `effort` and `fast` are the session's choice (absent: the agent's default, fast mode off); `active` is what the agent
 * confirmed it runs.
 */
export interface ModelPicker {
  choices: AgentModelChoice[]
  model?: string
  effort?: string
  fast?: boolean
  active?: { model?: string; effort?: string }
  onChange: (model: string | undefined, effort: string | undefined, fast: boolean) => void
}

/** The agent's own name for a model id or alias, preferring a concrete model over the `default` alias. */
function modelName(choices: AgentModelChoice[], id: string | undefined): string | undefined {
  if (!id) return undefined
  const resolved = choices.find((c) => c.model === id)?.resolved ?? id
  const named = choices.find((c) => c.model !== DEFAULT && (c.resolved ?? c.model) === resolved) ?? choices.find((c) => c.model === id)
  return named ? modelLabel(named) : id === DEFAULT ? undefined : id
}

/** An attached image: shown at once from a local object URL while it uploads; `imageId` is the server's once it has. */
type Pending = { key: string; name: string; preview: string; state: 'uploading' | 'done' | 'error'; imageId?: string }
/**
 * What a sent message names: the server ids of its attached images. From a composer that `sendsWhileUploading`, an image still on its
 * way has a stand-in `id` and `ready`, which resolves its server id; `preview` is its local copy.
 */
export type AttachedImage = { id: string; name: string; preview?: string; ready?: Promise<string> }
/** The markdown that puts attached images in a message; the chat shows them as thumbnails and the agent gets them as images. */
export const withImages = (text: string, images: AttachedImage[]) => [text.trim(), ...images.map((i) => `![${i.name.replace(/[[\]\n]/g, ' ')}](dorks-image:${i.id})`)].filter(Boolean).join('\n\n')
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
const MAX_IMAGE = 8 * 1024 * 1024

/**
 * The images attached to each composer's next message, by draft key (a chat's id, `new` for the new session form): kept outside the
 * component like the text draft, so they are still attached after visiting another chat, and an upload that ends meanwhile still lands
 * in its own draft. In memory only: a reload drops them (their previews are local object URLs).
 */
const attachmentDrafts = new Map<string, Pending[]>()
/** Each attached image's upload, by its key, while it may still be sent. */
const uploads = new Map<string, Promise<string>>()
const draftListeners = new Set<() => void>()
const NO_FILES: Pending[] = []
const subscribeDrafts = (listener: () => void) => {
  draftListeners.add(listener)
  return () => void draftListeners.delete(listener)
}
function updateDraft(key: string, next: (current: Pending[]) => Pending[]) {
  const files = next(attachmentDrafts.get(key) ?? NO_FILES)
  if (files.length) attachmentDrafts.set(key, files)
  else attachmentDrafts.delete(key)
  draftListeners.forEach((listener) => listener())
}

/**
 * Attaches images already on the server (a queued message taken back into the composer) to `draftKey`'s next message, after the ones
 * attached there; `preview` is the server's image URL.
 */
export function restoreAttachments(draftKey: string, images: { id: string; name: string; preview: string }[]) {
  if (!images.length) return
  updateDraft(draftKey, (current) => [...current, ...images.map((i) => ({ key: crypto.randomUUID(), name: i.name, preview: i.preview, state: 'done' as const, imageId: i.id }))])
}

/** Images attached to the next message: added, uploaded at once, removed, and cleared once sent. Kept per `draftKey` across visits. */
function useAttachments(upload: ((file: File) => Promise<string>) | undefined, draftKey: string | undefined) {
  const ownKey = useId()
  const key = draftKey ?? ownKey
  const files = useSyncExternalStore(subscribeDrafts, () => attachmentDrafts.get(key) ?? NO_FILES)
  const setFiles = (next: (current: Pending[]) => Pending[]) => updateDraft(key, next)
  // Without a draft key nothing outlives the composer.
  useEffect(
    () =>
      draftKey === undefined
        ? () =>
            setFiles((current) => {
              current.forEach((f) => URL.revokeObjectURL(f.preview))
              return []
            })
        : undefined,
    [key],
  )
  const attach = (list: File[]) => {
    if (!upload) return
    const images = list.filter((f) => IMAGE_TYPES.includes(f.type))
    const tooBig = images.filter((f) => f.size > MAX_IMAGE)
    if (images.length < list.length) toast.error('Only PNG, JPEG, WebP and GIF images can be attached.')
    if (tooBig.length) toast.error('Images can be at most 8 MB.')
    for (const file of images.filter((f) => f.size <= MAX_IMAGE)) {
      const key = crypto.randomUUID()
      setFiles((current) => [...current, { key, name: file.name || 'Pasted image', preview: URL.createObjectURL(file), state: 'uploading' }])
      const uploading = upload(file)
      uploads.set(key, uploading)
      uploading.then(
        (imageId) => setFiles((current) => current.map((f) => (f.key === key ? { ...f, state: 'done', imageId } : f))),
        () => {
          toast.error('Could not upload the image')
          setFiles((current) => current.map((f) => (f.key === key ? { ...f, state: 'error' } : f)))
        },
      )
    }
  }
  const remove = (key: string) =>
    setFiles((current) =>
      current.filter((f) => {
        if (f.key === key) URL.revokeObjectURL(f.preview)
        return f.key !== key
      }),
    )
  /** Only what was sent goes: an image attached while it was sending stays for the next message. `kept`: the thread shows their local copies. */
  const clearSent = (sent: Pending[], kept = false) => {
    setFiles((current) => current.filter((f) => !sent.includes(f)))
    sent.forEach((f) => {
      uploads.delete(f.key)
      if (!kept) URL.revokeObjectURL(f.preview)
    })
  }
  /** What a composer that sends while images upload attaches: every image but a failed one, those still uploading with their upload. */
  const eager = (): AttachedImage[] =>
    files.flatMap((f) =>
      f.state === 'done' && f.imageId
        ? [{ id: f.imageId, name: f.name, preview: f.preview }]
        : f.state === 'uploading' && uploads.has(f.key)
          ? [{ id: f.key.replaceAll('-', ''), name: f.name, preview: f.preview, ready: uploads.get(f.key) }]
          : [],
    )
  const ready = files.filter((f) => f.state === 'done' && f.imageId)
  const uploading = files.some((f) => f.state === 'uploading')
  return { files, attach, remove, clearSent, ready, uploading, eager }
}

/**
 * Files dragged into the window (from Finder or another app) go to `attach` wherever they are dropped, so the whole chat is the drop
 * target; returns whether files are being dragged toward this box, to highlight it. With several composers on screen (a crew's worker
 * panel beside its chat) a drop goes to the nearest one only (lib/fileDrop.ts). While not `enabled` nothing is taken, and a dropped
 * file is still kept from replacing the page.
 */
function useFileDrop(attach: (files: File[]) => void, enabled: boolean, formRef: RefObject<HTMLFormElement | null>) {
  const [dragging, setDragging] = useState(false)
  const attachRef = useRef(enabled ? attach : undefined)
  attachRef.current = enabled ? attach : undefined
  useEffect(() => {
    const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files')
    const mine = (e: DragEvent) => !!attachRef.current && !!formRef.current && dropZoneFor(e.target) === formRef.current
    const unregister = addDropZone({ form: () => formRef.current, enabled: () => !!attachRef.current })
    // dragenter/dragleave fire for every child crossed; the count is back at 0 only once the drag has left the window.
    let depth = 0
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return
      depth++
      setDragging(mine(e))
    }
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return
      depth = Math.max(0, depth - 1)
      if (!depth) setDragging(false)
    }
    const over = (e: DragEvent) => {
      if (!hasFiles(e)) return
      e.preventDefault()
      const own = mine(e)
      setDragging(own)
      // Each composer sees the event; only the one that would take the file says what happens to it.
      if (e.dataTransfer && (own || !dropZoneFor(e.target))) e.dataTransfer.dropEffect = own ? 'copy' : 'none'
    }
    const drop = (e: DragEvent) => {
      depth = 0
      setDragging(false)
      if (!hasFiles(e)) return
      e.preventDefault()
      const files = Array.from(e.dataTransfer?.files ?? [])
      if (files.length && mine(e)) attachRef.current?.(files)
    }
    window.addEventListener('dragenter', enter)
    window.addEventListener('dragleave', leave)
    window.addEventListener('dragover', over)
    window.addEventListener('drop', drop)
    return () => {
      unregister()
      window.removeEventListener('dragenter', enter)
      window.removeEventListener('dragleave', leave)
      window.removeEventListener('dragover', over)
      window.removeEventListener('drop', drop)
    }
  }, [formRef])
  return dragging && enabled
}

/** One attached image: a 112px tile with the image filling it (a click opens it in the composer's lightbox), its upload state, and a remove button. */
function AttachmentTile({ file, index, onRemove }: { file: Pending; index: number; onRemove: () => void }) {
  const failed = file.state === 'error'
  return (
    <div
      data-testid="composer-attachment"
      data-state={file.state}
      title={failed ? `${file.name}: upload failed` : file.name}
      className="group/tile relative size-28 shrink-0 overflow-hidden rounded-[10px] bg-muted"
    >
      <ImageTrigger index={index} aria-label={`Open ${file.name}`} className="block size-full cursor-zoom-in outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
        {({ imageRef, morphRef }) => (
          <SessionImage
            ref={(node) => {
              imageRef(node)
              morphRef(node)
            }}
            src={file.preview}
            alt={file.name}
            className={`size-full object-cover object-top ${file.state === 'done' ? '' : 'opacity-50'}`}
          />
        )}
      </ImageTrigger>
      <span
        aria-hidden
        className={`pointer-events-none absolute inset-0 rounded-[10px] outline outline-1 -outline-offset-1 ${failed ? 'outline-destructive' : 'outline-black/10 dark:outline-white/10'}`}
      />
      {file.state === 'uploading' && <LoaderCircleIcon aria-label="Uploading" className="absolute inset-0 m-auto size-5 animate-spin text-foreground" />}
      {failed && (
        <span role="alert" className="absolute inset-x-0 bottom-0 bg-destructive px-2 py-1 text-xs text-white">
          Upload failed
        </span>
      )}
      <button
        type="button"
        aria-label={`Remove ${file.name}`}
        onClick={onRemove}
        className="absolute top-1.5 right-1.5 flex size-5 items-center justify-center rounded-full bg-black/70 text-white opacity-0 outline-none transition-opacity group-hover/tile:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring [@media(hover:none)]:opacity-100"
      >
        <XIcon className="size-3" />
      </button>
    </div>
  )
}

/** The main button: Stop while the agent works, else send (or create the session). */
/** Enter sends (steering a running turn); ⌘ Enter (Ctrl Enter) queues for after the turn when `queue` is given; Shift Enter is a new line. */
export function onEnter(e: KeyboardEvent<HTMLTextAreaElement>, send: () => void, onQueue: unknown, queue: () => void) {
  if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
  e.preventDefault()
  if ((e.metaKey || e.ctrlKey) && onQueue) queue()
  else send()
}

/**
 * Queued messages head a muted frame the white box sits in, card on card like a fenced code block (the box overlaps the frame's
 * hairline on three sides): rows joined to the composer, not the reply banner's cards. Without a queue, just the box.
 */
function QueueFrame({ queued, children }: { queued?: ReactNode; children: ReactNode }) {
  if (!queued) return children
  return (
    <div data-queue className="flex flex-col rounded-[17px] border border-border bg-muted dark:bg-card">
      {queued}
      {children}
    </div>
  )
}

/** The + that attaches images: round, on a constant grey fill, like the main button's pill across from it. */
function AttachButton({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
  return (
    <Tip label="Attach images">
      <InputGroupButton
        size="icon-sm"
        variant="ghost"
        className="size-7 text-muted-foreground hover:text-foreground rounded-full bg-foreground/[0.06] hover:bg-foreground/[0.1]"
        aria-label="Attach images"
        disabled={disabled}
        onClick={onClick}
      >
        <PlusIcon className="size-4" />
      </InputGroupButton>
    </Tip>
  )
}

/** The send arrow: lucide's ArrowUp is drawn short and sits high at 14px; this one is 16px with the shaft spanning the box, centered on its middle. Lighter on the phone, beside iOS's thin glyphs. */
function SendArrow({ phone }: { phone: boolean }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden fill="none" stroke="currentColor" strokeWidth={phone ? 1.5 : 1.75} strokeLinecap="round" strokeLinejoin="round" className="size-4!">
      <path d="M8 13.25V2.75M3.5 7.25 8 2.75l4.5 4.5" />
    </svg>
  )
}

function MainButton({ onStop, isNewSession, pending, canSend, canQueue }: { onStop?: () => void; isNewSession: boolean; pending: boolean; canSend: boolean; canQueue: boolean }) {
  const phone = usePhoneThread()
  const style = `${MAIN} ${phone ? 'h-8 w-10 transition-none hover:bg-foreground' : 'h-7 w-9'}`
  const showQueueShortcut = canQueue && !phone
  // While the agent works the button is Stop, until there is something to send: then it sends now, steering the turn.
  if (onStop && !canSend) {
    return (
      <Tip label="Stop agent">
        <InputGroupButton size="icon-sm" variant="default" className={style} aria-label="Stop agent" onClick={onStop}>
          <SquareIcon className="size-3! fill-current" />
        </InputGroupButton>
      </Tip>
    )
  }
  const label = isNewSession ? 'Create worker' : onStop ? (showQueueShortcut ? `Steer now (${SEND_KEY} Enter queues it instead)` : 'Steer now') : 'Send message'
  return (
    <Tip
      label={
        onStop && showQueueShortcut && !isNewSession ? (
          <KeyHints
            hints={[
              ['Steer now', ['Enter']],
              ['Queue', ['mod', 'Enter']],
            ]}
          />
        ) : (
          label
        )
      }
    >
      <InputGroupButton type="submit" size="icon-sm" variant="default" className={style} aria-label={label} disabled={!canSend}>
        {pending ? <LoaderCircleIcon className="animate-spin" /> : <SendArrow phone={!!phone} />}
      </InputGroupButton>
    </Tip>
  )
}

/** Whether the session needs a repository, and the box's hint: the caller's, else what the mode's agent is asked for. */
function modeOf(mode: ModeChoice | undefined, placeholder: string | undefined, environment: EnvironmentChoice | undefined) {
  const needsRepo = !mode || mode.value === 'code'
  return {
    needsRepo,
    hint: placeholder ?? MODE_HINTS[mode?.value ?? 'code'],
    hasEnvironment: !environment || !needsRepo || !!environment.value.noProject || !!environment.value.repo.trim(),
  }
}

/** Where the session runs: the environment chooser for a new session, else its build (or, without one known, its repository). */
function RepositoryControl({
  repo,
  build,
  environment,
  disabled,
  hidden,
  needsRepo,
  local,
}: {
  repo?: string
  build?: string | null
  environment?: EnvironmentChoice
  disabled: boolean
  hidden?: boolean
  needsRepo: boolean
  local?: boolean
}) {
  if (hidden) return null
  // A local session works on this computer, in its own clone of its repository (docs/local-dorks.md): no build, no sandbox.
  if (local && !environment) {
    return (
      <span title={repo ? `On ${HERE}, in a clone of ${repo}` : `On ${HERE}`} data-testid="chat-local" className="flex h-7 min-w-0 items-center gap-1.5 px-2 text-[13px] text-muted-foreground">
        <LaptopIcon className="size-3.5 shrink-0" />
        <span className="max-w-48 truncate">{repo || 'Local'}</span>
      </span>
    )
  }
  // A dork works in no repository: no chooser for a new one.
  if (environment) return needsRepo ? <EnvironmentPicker choice={environment} disabled={disabled} /> : null
  if (build !== undefined) {
    const name = build ?? 'Base machine'
    return (
      <span title={repo ? `${name}, ${repo}` : name} data-testid="chat-build" className="flex h-7 min-w-0 items-center gap-1.5 px-2 text-[13px] text-muted-foreground">
        <BoxIcon className="size-3.5 shrink-0" />
        <span className="max-w-48 truncate">{name}</span>
      </span>
    )
  }
  if (!needsRepo && !repo) return null
  if (repo === undefined) return null
  return (
    <span title={repo} data-testid="chat-repository" className="flex h-7 min-w-0 items-center gap-1.5 px-2 text-[13px] text-muted-foreground">
      {repo ? <OwnerAvatar owner={ownerOf(repo)} size={16} className="size-3.5 shrink-0" /> : <FolderIcon className="size-3.5 shrink-0" />}
      <span className="max-w-48 truncate">{repo || 'No repository'}</span>
    </span>
  )
}

const effortName = (effort: string) => EFFORT_NAMES[effort] ?? effort

/** Something to send: text, an image, or a reply with a note (the note is what the owner wrote). */
const hasMessage = (text: string, images: number, reply?: Reply) => text.trim().length > 0 || images > 0 || !!reply?.note?.trim()

/** The model menu is locked while sending; a box locked because the chosen agent is not connected keeps it, so another is a click away. */
const menuLocked = (pending: boolean, disabled: boolean | undefined, canSwitch: boolean) => pending || (!!disabled && !canSwitch)

/** The model menu's label, confirmed model, and fast-mode state. */
function modelMenuState(provider: AgentProvider, picker: ModelPicker | undefined, agentLabel: string | undefined) {
  const models = picker
  const choices = models?.choices ?? []
  // The trigger shows the selected model. The menu separately shows what the agent has confirmed.
  const active = models?.active?.model ? models.active : undefined
  const chosen = models && (modelName(choices, models.model) ?? modelName(choices, active?.model) ?? modelName(choices, DEFAULT))
  // Always a model, never the agent ("Claude Code") or "Default model": what the agent runs, else what was chosen, else the model the
  // agent starts on (the short list's first of that agent).
  const label = chosen || agentLabel || startingModelName(provider)
  const choice = choices.find((c) => c.model === (models?.model ?? DEFAULT))
  // Fast mode only for a model that offers it.
  const fastOffered = !!choice?.fast
  const fast = fastOffered && !!models?.fast
  return { models, choices, active, label, fastOffered, fast }
}

/** A model in the menu: an agent and one of its models (none: the agent's own default). The effort it starts at is `startingEffort`'s. */
type ModelEntry = { key: string; provider: AgentProvider; model?: string; name: string; detail?: string }

/**
 * The menu's short list, in this order: the owner's pick across the agents. Everything else (older Claude models, every Antigravity and
 * OpenCode model the agent reported, the ChatGPT plan's Codex models) is one search away. Two Codex models are
 * named here for a first session, before any Codex session has listed the plan's; one the plan cannot use pauses the session and asks
 * for another.
 */
const CURATED: ModelEntry[] = [
  { key: 'claude:opus', provider: 'claude', model: 'opus', name: 'Claude Opus 5.5' },
  { key: 'codex:gpt-6.2-sol', provider: 'codex', model: 'gpt-6.2-sol', name: 'GPT Sol 6.2' },
  { key: 'claude:fable', provider: 'claude', model: 'fable', name: 'Fable 5.2' },
  // Antigravity's effort is part of the slug: these name the family, and `curated` fills in the effort it starts at.
  { key: 'antigravity:gemini-4-carbon', provider: 'antigravity', model: 'gemini-4-carbon', name: 'Gemini Carbon' },
  { key: 'antigravity:gemini-4-neon', provider: 'antigravity', model: 'gemini-4-neon', name: 'Gemini Neon' },
  { key: 'devin:default', provider: 'devin', name: 'Devin' },
  { key: 'claude:sonnet', provider: 'claude', model: 'sonnet', name: 'Sonnet 5.5' },
  { key: 'codex:gpt-6.2-astra', provider: 'codex', model: 'gpt-6.2-astra', name: 'GPT Astra 6.2' },
]

/** The model a session of `provider` starts on when none is named, by name: the short list's first of that agent. */
const startingModelName = (provider: AgentProvider) => CURATED.find((e) => e.provider === provider)?.name ?? AGENT_NAMES[provider]

/**
 * Switches to a model from the menu. Every model starts at its own effort (the owner's last pick for it, or the recommended one),
 * never the previous model's; fast mode stays on only where the new model offers it.
 */
function pickModel(
  e: ModelEntry,
  ctx: {
    provider: AgentProvider
    setProvider?: (provider: AgentProvider, choice?: { model?: string; effort?: string }) => void
    models?: ModelPicker
    choices: AgentModelChoice[]
    catalog: Partial<Record<AgentProvider, AgentModelChoice[]>>
    searched: boolean
  },
) {
  const { provider, models, choices } = ctx
  // A Gemini slug found by search and picked by its effort (`gemini-4-neon-high`) is that family's effort from now on.
  const gemini = ctx.searched && e.provider === 'antigravity' ? GEMINI_EFFORT.exec(e.model ?? '') : null
  if (gemini) rememberEffort('antigravity', gemini[1], gemini[2]!)
  const effort = effortFor(e, { ...ctx.catalog, [provider]: choices })
  if (e.provider !== provider) return ctx.setProvider?.(e.provider, e.model ? { model: e.model, effort } : {})
  if (!models) return
  if (provider !== 'claude') return models.onChange(e.model, effort, false)
  const next = choices.find((c) => c.model === (e.model ?? DEFAULT))
  models.onChange(e.model, effort, !!models.fast && !!next?.fast)
}

/** An Antigravity family's efforts: the ones its slugs in the list carry, or all of them before agy has listed any. */
function geminiEfforts(family: string, known: readonly AgentModelChoice[]): string[] {
  const listed = GEMINI_LEVELS.filter((e) => known.some((c) => c.model === `${family}-${e}`))
  return listed.length ? listed : ['low', 'medium', 'high']
}

/** The Antigravity models known: the list agy gave, and a running Antigravity session's own. */
const geminiKnown = (provider: AgentProvider, choices: AgentModelChoice[], catalog?: Partial<Record<AgentProvider, AgentModelChoice[]>>) => [
  ...(catalog?.antigravity ?? []),
  ...(provider === 'antigravity' ? choices : []),
]

/** The short list with each Antigravity family on the slug for the effort it starts at, named in grey beside it. */
function curated(known: readonly AgentModelChoice[]): ModelEntry[] {
  return CURATED.map((e) => {
    if (e.provider !== 'antigravity' || !e.model) return e
    const effort = startingEffort('antigravity', e.model, geminiEfforts(e.model, known)) ?? 'medium'
    return { ...e, key: `antigravity:${e.model}-${effort}`, model: `${e.model}-${effort}`, detail: effortName(effort) }
  })
}

/** The effort a model picked from the menu starts at, so the trigger and what is sent agree from the first message. */
function effortFor(e: ModelEntry, catalog: Partial<Record<AgentProvider, AgentModelChoice[]>>): string | undefined {
  if (e.provider === 'claude') return claudeStartingEffort(catalog.claude ?? [], e.model)
  if (e.provider === 'codex') return e.model ? startingEffort('codex', e.model, CODEX_EFFORTS) : undefined
  return undefined
}

/** Antigravity's names carry their effort in brackets ("Gemini 4 Neon (High)"): the name, and the effort in grey. */
function splitDetail(name: string): { name: string; detail?: string } {
  const m = /^(.*?)\s*\(([^)]*)\)\s*$/.exec(name)
  return m ? { name: m[1]!, detail: m[2] } : { name }
}

/** What the search finds beyond the short list: the models each agent reported (the session's own, and the lists known ahead). */
function searchableModels(catalog: Partial<Record<AgentProvider, AgentModelChoice[]>>, short: ModelEntry[]): ModelEntry[] {
  const reported = (Object.entries(catalog) as [AgentProvider, AgentModelChoice[] | undefined][]).flatMap(([provider, choices]) =>
    (choices ?? [])
      .filter((c) => c.model !== DEFAULT)
      .map((c): ModelEntry => ({ key: `${provider}:${c.model}`, provider, model: c.model, ...(provider === 'claude' ? { name: modelLabel(c) } : splitDetail(c.name || c.model)) })),
  )
  const seen = new Set(short.map((e) => e.key))
  return [...short, ...reported.filter((e) => !seen.has(e.key))]
}

/**
 * The menu's rows for a query. A running session keeps its agent (`own`): it offers every model that agent can switch to, not the
 * other agents' greyed out, and searches only those.
 */
function menuEntries(o: {
  provider: AgentProvider
  setProvider?: unknown
  models?: ModelPicker
  choices: AgentModelChoice[]
  short: ModelEntry[]
  catalog: Partial<Record<AgentProvider, AgentModelChoice[]>>
  q: string
}) {
  const own = !o.setProvider && !!o.models
  const listed = own ? ownModels(o.provider, o.choices, o.short, o.catalog) : o.short
  const pool = own ? listed : searchableModels({ ...o.catalog, [o.provider]: o.choices }, o.short)
  const entries = o.q ? pool.filter((e) => `${AGENT_NAMES[e.provider]} ${e.name} ${e.detail ?? ''} ${e.model ?? ''}`.toLowerCase().includes(o.q)) : listed
  return { own, entries, pool }
}

/**
 * A running session's own models: every one its agent reported, each with the effort it starts at in grey (Antigravity's is in its
 * name). Before the agent has reported any, the short list's models of that agent.
 */
function ownModels(provider: AgentProvider, choices: AgentModelChoice[], short: ModelEntry[], catalog: Partial<Record<AgentProvider, AgentModelChoice[]>>): ModelEntry[] {
  const reported = choices.filter((c) => c.model !== DEFAULT)
  if (!reported.length) return short.filter((e) => e.provider === provider)
  const all = { ...catalog, [provider]: choices }
  const entries = reported.map((c): ModelEntry => {
    const base: ModelEntry = { key: `${provider}:${c.model}`, provider, model: c.model, ...(provider === 'claude' ? { name: modelLabel(c) } : splitDetail(c.name || c.model)) }
    if (provider === 'antigravity' || provider === 'opencode' || provider === 'devin') return base
    const effort = provider === 'codex' ? startingEffort('codex', c.model, c.efforts.length ? [...c.efforts] : CODEX_EFFORTS) : effortFor(base, all)
    return effort ? { ...base, detail: effortName(effort) } : base
  })
  return entries
}

/** What the agent itself reported, so the trigger is never only what was asked for. */
function ModelConfirmation({ active }: { active?: { model?: string; effort?: string } }) {
  return (
    <p className="pt-2.5 text-xs text-muted-foreground" data-testid="model-confirmation">
      {active ? (
        <>
          Running <span className="font-mono">{active.model}</span>
          {active.effort ? ` at ${effortName(active.effort).toLowerCase()} effort` : ''}.
        </>
      ) : (
        'Applies from your next message.'
      )}
    </p>
  )
}

/** Fast mode, on the Claude models that offer it: a switch beside the chosen model's name. */
function FastModeSetting({ models, offered, fast }: { models: ModelPicker; offered: boolean; fast: boolean }) {
  return (
    <label className={`flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground ${offered ? 'cursor-pointer' : ''}`} title={offered ? undefined : 'This model has no fast mode'}>
      <ZapIcon aria-hidden className="size-3 fill-current" />
      Fast
      <Switch size="sm" checked={fast} disabled={!offered} onCheckedChange={(on) => models.onChange(models.model, models.effort, on)} aria-label="Fast mode" />
    </label>
  )
}

/** The models a picker tab lists: the owner's starred ones, or one provider's. */
type PickerTab = 'favorites' | AgentProvider
/** A tab's name: the company whose models it lists. */
const PROVIDER_NAMES: Record<AgentProvider, string> = { claude: 'Anthropic', codex: 'OpenAI', antigravity: 'Google', opencode: 'OpenCode', devin: 'Devin', pi: 'Pi' }

/** The owner's starred models, by entry key, kept on this device. */
const FAVORITES_KEY = 'dorks.model-favorites'
const favoriteListeners = new Set<() => void>()
const subscribeFavorites = (listener: () => void) => {
  favoriteListeners.add(listener)
  return () => void favoriteListeners.delete(listener)
}
const readFavorites = () => (typeof localStorage === 'undefined' ? '[]' : (localStorage.getItem(FAVORITES_KEY) ?? '[]'))
function useFavorites() {
  const raw = useSyncExternalStore(subscribeFavorites, readFavorites, () => '[]')
  const keys = useMemo<string[]>(() => {
    try {
      const parsed: unknown = JSON.parse(raw)
      return Array.isArray(parsed) ? parsed.filter((k): k is string => typeof k === 'string') : []
    } catch {
      return []
    }
  }, [raw])
  const toggle = (key: string) => {
    const next = keys.includes(key) ? keys.filter((k) => k !== key) : [...keys, key]
    localStorage.setItem(FAVORITES_KEY, JSON.stringify(next))
    favoriteListeners.forEach((listener) => listener())
  }
  return { keys, toggle }
}

/** An effort as five bars, one more per level from low to max. */
const EFFORT_LEVEL: Record<string, number> = { none: 1, minimal: 1, low: 1, medium: 2, high: 3, xhigh: 4, max: 5 }
function EffortMeter({ effort }: { effort: string }) {
  const level = EFFORT_LEVEL[effort] ?? 2
  return (
    <span aria-hidden className="flex h-3 items-end gap-[2px]">
      {[1, 2, 3, 4, 5].map((bar) => (
        <span key={bar} className={`w-[3px] rounded-[1px] bg-current ${bar <= level ? '' : 'opacity-25'}`} style={{ height: `${4 + bar * 1.6}px` }} />
      ))}
    </span>
  )
}

/**
 * The picker's tabs: Favorites, then a tab per provider with its logo, and + to add a provider or a key (Settings, Connections).
 * Left and Right move between them, from the search field too while it is empty.
 */
function PickerTabs({ tabs, tab, onTab }: { tabs: PickerTab[]; tab: PickerTab; onTab: (tab: PickerTab) => void }) {
  return (
    <div role="tablist" aria-label="Providers" className="flex items-center gap-1 border-b border-border px-2 py-1.5">
      {tabs.map((t) => {
        const name = t === 'favorites' ? 'Favorites' : PROVIDER_NAMES[t]
        const on = t === tab
        return (
          <Tip key={t} label={name}>
            <button
              type="button"
              role="tab"
              aria-selected={on}
              aria-label={name}
              tabIndex={on ? 0 : -1}
              data-picker-tab={t}
              onClick={() => onTab(t)}
              onKeyDown={(e) => {
                const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
                if (!step) return
                e.preventDefault()
                const next = tabs[(tabs.indexOf(t) + step + tabs.length) % tabs.length]!
                onTab(next)
                e.currentTarget.parentElement?.parentElement?.querySelector<HTMLElement>(`[data-picker-tab="${next}"]`)?.focus()
              }}
              className={`flex size-8 items-center justify-center rounded-[8px] outline-none transition-colors duration-100 focus-visible:ring-2 focus-visible:ring-ring/50 motion-reduce:transition-none ${on ? 'bg-brand/12 text-brand' : 'text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground'}`}
            >
              {t === 'favorites' ? <StarIcon className={`size-4 ${on ? 'fill-current' : ''}`} /> : <ModelMark entry={{ provider: t, model: t === 'codex' ? 'gpt' : undefined }} />}
            </button>
          </Tip>
        )
      })}
      <Tip label="Add a provider or key">
        <Link
          to="/settings/$page"
          params={{ page: 'connections' }}
          aria-label="Add a provider or key"
          className="ms-auto flex size-8 items-center justify-center rounded-[8px] text-muted-foreground outline-none hover:bg-foreground/[0.05] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          <PlusIcon className="size-4" />
        </Link>
      </Tip>
    </div>
  )
}

/** One model in the picker: its logo and name; hovered (or reached by the arrows), the effort it runs at and a star to keep it in Favorites. */
function ModelRow({
  entry,
  current,
  effort,
  favorite,
  disabled,
  onSelect,
  onFavorite,
}: {
  entry: ModelEntry
  current: boolean
  effort?: string
  favorite: boolean
  disabled: boolean
  onSelect: () => void
  onFavorite: () => void
}) {
  const reveal = 'opacity-0 transition-opacity duration-100 group-hover/command-item:opacity-100 group-data-selected/command-item:opacity-100 motion-reduce:transition-none'
  return (
    <CommandItem value={entry.key} disabled={disabled} data-checked={current ? 'true' : undefined} onSelect={onSelect} className={REPO_ITEM} title={entry.model}>
      <ModelMark entry={entry} />
      <span className="min-w-0 flex-1 truncate">{entry.name}</span>
      {effort && (
        <span className={`flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground ${reveal}`} data-row-effort>
          {effortName(effort)}
          <EffortMeter effort={effort} />
        </span>
      )}
      <button
        type="button"
        aria-label={favorite ? `Remove ${entry.name} from Favorites` : `Add ${entry.name} to Favorites`}
        aria-pressed={favorite}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation()
          onFavorite()
        }}
        className={`pointer-events-auto flex size-5 shrink-0 items-center justify-center rounded-[4px] text-muted-foreground outline-none hover:text-foreground ${favorite ? '' : reveal}`}
      >
        <StarIcon className={`size-3.5! ${favorite ? 'fill-current text-foreground' : ''}`} />
      </button>
    </CommandItem>
  )
}

/**
 * The chosen model's effort as a slider with a stop for each effort it offers, named under the track, the current one in bold. Left and
 * Right (or Down and Up), Home and End move it; a click or a drag picks the nearest stop.
 */
function EffortSlider({ choice, disabled }: { choice: EffortChoice; disabled: boolean }) {
  const { efforts, effort, set } = choice
  const track = useRef<HTMLDivElement>(null)
  const thumb = useRef<HTMLSpanElement>(null)
  const last = efforts.length - 1
  const found = efforts.indexOf(effort ?? '')
  const index = found >= 0 ? found : Math.max(0, efforts.indexOf('medium'))
  const at = (i: number) => (last > 0 ? (i / last) * 100 : 50)
  const go = (i: number) => {
    const next = efforts[Math.min(last, Math.max(0, i))]
    if (next && next !== effort) set(next)
  }
  const nearest = (x: number) => {
    const r = track.current?.getBoundingClientRect()
    return r && r.width ? Math.round(((x - r.left) / r.width) * last) : index
  }
  const keys: Record<string, number> = { ArrowLeft: index - 1, ArrowDown: index - 1, ArrowRight: index + 1, ArrowUp: index + 1, Home: 0, End: last }
  return (
    <div className={`pt-3 ${disabled ? 'opacity-50' : ''}`} data-testid="effort-slider">
      <div
        ref={track}
        className="relative mx-2 h-4 touch-none"
        onPointerDown={(e) => {
          if (disabled) return
          e.currentTarget.setPointerCapture(e.pointerId)
          thumb.current?.focus()
          go(nearest(e.clientX))
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) go(nearest(e.clientX))
        }}
      >
        <span className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-foreground/10" />
        <span
          className="absolute top-1/2 left-0 h-1 -translate-y-1/2 rounded-full bg-brand transition-[width] duration-150 ease-out motion-reduce:transition-none"
          style={{ width: `${at(index)}%` }}
        />
        {efforts.map((e, i) => (
          <span
            key={e}
            className={`absolute top-1/2 size-1 -translate-x-1/2 -translate-y-1/2 rounded-full ${i < index ? 'bg-brand-foreground/70' : 'bg-foreground/25'}`}
            style={{ left: `${at(i)}%` }}
          />
        ))}
        <span
          ref={thumb}
          role="slider"
          tabIndex={disabled ? -1 : 0}
          aria-label="Effort"
          aria-valuemin={0}
          aria-valuemax={last}
          aria-valuenow={index}
          aria-valuetext={effortName(efforts[index] ?? '')}
          aria-disabled={disabled || undefined}
          onKeyDown={(e) => {
            const next = keys[e.key]
            if (next === undefined || disabled) return
            e.preventDefault()
            e.stopPropagation()
            go(next)
          }}
          className="absolute top-1/2 size-4 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-[0_1px_3px_oklch(0_0_0/0.3)] ring-1 ring-black/10 outline-none transition-[left] duration-150 ease-out focus-visible:ring-3 focus-visible:ring-ring/50 motion-reduce:transition-none"
          style={{ left: `${at(index)}%` }}
        />
      </div>
      <div className="relative mx-2 mt-1.5 h-4 text-[11px] leading-4">
        {efforts.map((e, i) => (
          <button
            key={e}
            type="button"
            tabIndex={-1}
            disabled={disabled}
            onClick={() => go(i)}
            className={`absolute top-0 whitespace-nowrap ${i === index ? 'font-semibold text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
            style={{ left: `${at(i)}%`, transform: i === 0 && last > 0 ? 'translateX(-0.5rem)' : i === last && last > 0 ? 'translateX(calc(-100% + 0.5rem))' : 'translateX(-50%)' }}
          >
            {effortName(e)}
          </button>
        ))}
      </div>
    </div>
  )
}

/** A model's mark: GPT models show ChatGPT's (they run on Codex, but the model is what the menu names), the rest their agent's. */
function ModelMark({ entry }: { entry: Pick<ModelEntry, 'provider' | 'model'> }) {
  // ChatGPT's mark fills about two thirds of its square, so enlarge it within the icon slot.
  if (entry.provider === 'codex' && entry.model) return <Logo {...LOGOS.openai} className="size-3.5 scale-150" />
  return <ProviderIcon provider={entry.provider} />
}

const CODEX_EFFORTS = ['low', 'medium', 'high', 'xhigh']
const GEMINI_LEVELS = ['low', 'medium', 'high', 'xhigh']
const GEMINI_EFFORT = /^(.*)-(low|medium|high|xhigh)$/

/**
 * The chosen model's efforts and how to change it. Every model has one: Claude's are the ones the model reports, Codex's are its four,
 * and an Antigravity model's effort is part of its slug (`gemini-4-neon-high`), so changing it picks the family's other slug.
 */
function effortChoice(
  provider: AgentProvider,
  models: ModelPicker | undefined,
  choices: AgentModelChoice[],
  catalog: Partial<Record<AgentProvider, AgentModelChoice[]>>,
  active?: { effort?: string },
) {
  if (!models) return undefined
  if (provider === 'antigravity') {
    const m = GEMINI_EFFORT.exec(models.model ?? '')
    if (!m) return undefined
    const family = m[1]!
    const effort = m[2]!
    const efforts = [...new Set([...geminiEfforts(family, [...(catalog.antigravity ?? []), ...choices]), effort])].sort((a, b) => GEMINI_LEVELS.indexOf(a) - GEMINI_LEVELS.indexOf(b))
    return {
      efforts,
      effort,
      set: (e: string) => {
        rememberEffort('antigravity', family, e)
        models.onChange(`${family}-${e}`, undefined, false)
      },
    }
  }
  if (provider === 'codex') {
    // The efforts the plan lists for the model once Codex has reported them; a session on Codex's own default runs it at high.
    const listed = choices.find((c) => c.model === models.model)?.efforts
    const efforts: string[] = listed?.length ? [...listed] : CODEX_EFFORTS
    const effort = models.effort ?? (models.model ? startingEffort('codex', models.model, efforts) : 'high')
    return {
      efforts,
      effort,
      set: (e: string) => {
        if (models.model) rememberEffort('codex', models.model, e)
        models.onChange(models.model, e, false)
      },
    }
  }
  const efforts: string[] = [...(choices.find((c) => c.model === (models.model ?? (provider === 'devin' ? models.active?.model : DEFAULT)))?.efforts ?? [])]
  if (!efforts.length) return undefined
  return {
    efforts,
    // None chosen: the one the agent reported running, else the one the model starts at.
    effort: models.effort ?? active?.effort ?? (provider === 'claude' ? claudeStartingEffort(choices, models.model) : undefined),
    set: (e: string) => {
      const model = models.model ?? (provider === 'devin' ? models.active?.model : undefined)
      rememberEffort(provider, model ?? DEFAULT, e)
      models.onChange(model, e, !!models.fast)
    },
  }
}
type EffortChoice = NonNullable<ReturnType<typeof effortChoice>>

/** The picker's button: the model's logo and name, the effort it runs at, and a zap with fast mode on. */
function ModelMenuTrigger({ provider, model, label, effort, fast, disabled }: { provider: AgentProvider; model?: string; label: string; effort?: string; fast: boolean; disabled: boolean }) {
  return (
    <PopoverTrigger
      disabled={disabled}
      render={
        <InputGroupButton
          size="sm"
          variant="ghost"
          aria-label={`Model: ${label}${effort ? `, ${effortName(effort).toLowerCase()} effort` : ''}${fast ? ', fast mode' : ''}`}
          title={label}
          className="min-w-0 shrink gap-1.5 px-2 text-[13px] text-muted-foreground motion-reduce:transition-none h-7"
          data-model-trigger
        />
      }
    >
      <ModelTriggerLabel provider={provider} model={model} label={label} />
      {effort && <span className="shrink-0">{effortName(effort)}</span>}
      {fast && <ZapIcon className="fill-current text-muted-foreground" />}
      <ChevronDownIcon className="size-3.5" />
    </PopoverTrigger>
  )
}

function modelSelection(provider: AgentProvider, models: ModelPicker | undefined, choices: AgentModelChoice[], active: { model?: string } | undefined) {
  const current = models?.model
  // The checked model can be the alias selected by the user or the resolved model the agent reported.
  const runs = active?.model ?? choices.find((c) => c.model === DEFAULT)?.resolved
  const resolves = (e: ModelEntry) => !!runs && !current && choices.find((c) => c.model === e.model)?.resolved === runs
  return (e: ModelEntry) => e.provider === provider && (e.model === current || resolves(e))
}

/**
 * The model picker: a search field, a tab for Favorites and one per provider, the models of the chosen tab (each with the effort it runs
 * at and a star on hover), and a footer with the chosen model, fast mode and the effort slider. New sessions can switch agents by
 * choosing a model; running sessions offer models from the current agent. The dork's Details use it too (DorkProfile).
 */
export function ModelControls({
  provider,
  setProvider,
  codexEnabled,
  codexHidden,
  openCodeEnabled,
  antigravityEnabled,
  devinEnabled,
  picker,
  agentLabel,
  isNewSession,
  catalog = {},
  disabled,
}: {
  provider: AgentProvider
  setProvider?: (provider: AgentProvider, choice?: { model?: string; effort?: string }) => void
  codexEnabled?: boolean
  codexHidden?: boolean
  openCodeEnabled?: boolean
  antigravityEnabled?: boolean
  devinEnabled?: boolean
  picker?: ModelPicker
  agentLabel?: string
  isNewSession: boolean
  catalog?: Partial<Record<AgentProvider, AgentModelChoice[]>>
  disabled: boolean
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [tab, setTab] = useState<PickerTab>(provider)
  const favorites = useFavorites()
  const { models, choices, active, label, fastOffered, fast } = modelMenuState(provider, picker, agentLabel)
  const enabled: Record<AgentProvider, boolean> = {
    claude: true,
    codex: !!codexEnabled,
    opencode: openCodeEnabled !== false,
    antigravity: antigravityEnabled !== false,
    devin: !!devinEnabled,
    pi: false,
  }
  const isCurrent = modelSelection(provider, models, choices, active)
  // Only new sessions can switch agents.
  const canPick = (e: ModelEntry) => isCurrent(e) || (e.provider === provider ? !!models : !!setProvider && enabled[e.provider])
  const effortNow = effortChoice(provider, models, choices, catalog, active)
  const short = curated(geminiKnown(provider, choices, catalog)).filter(
    (entry) => (entry.provider !== 'devin' || devinEnabled || provider === 'devin') && (entry.provider !== 'codex' || !codexHidden || provider === 'codex'),
  )
  const selected = short.find(isCurrent)
  const shownLabel = selected ? selected.name : label
  const q = query.trim().toLowerCase()
  const { entries, pool } = menuEntries({ provider, setProvider, models, choices, short, catalog, q })
  const tabs: PickerTab[] = ['favorites', ...new Set(pool.map((e) => e.provider))]
  const rows = q ? entries : tab === 'favorites' ? pool.filter((e) => favorites.keys.includes(e.key)) : pool.filter((e) => e.provider === tab)
  const known = { ...catalog, [provider]: choices }
  // The effort each row runs at: the chosen one for the model in use, else the one it would start at (an Antigravity slug names its own).
  const rowEffort = (e: ModelEntry) => (isCurrent(e) ? effortNow?.effort : e.provider === 'antigravity' ? GEMINI_EFFORT.exec(e.model ?? '')?.[2] : effortFor(e, known))
  const pick = (e: ModelEntry) => {
    setOpen(false)
    pickModel(e, { provider, setProvider, models, choices, catalog, searched: !!q })
  }
  const moveTab = (step: number) => setTab((t) => tabs[(tabs.indexOf(t) + step + tabs.length) % tabs.length] ?? provider)
  return (
    <div className="flex min-w-0 items-center">
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next)
          if (next) {
            setQuery('')
            setTab(provider)
          }
        }}
      >
        <ModelMenuTrigger provider={provider} model={models?.model ?? active?.model} label={shownLabel} effort={effortNow?.effort} fast={fast} disabled={disabled} />
        <PopoverContent align="end" className={`${MENU_POPUP_CLASS} w-[22rem] gap-0 p-0 ring-0`} data-testid="model-picker">
          <Command
            shouldFilter={false}
            loop
            className="rounded-none bg-transparent p-0"
            onKeyDown={(e) => {
              // Left and Right in the empty search field move between the tabs; typing searches every provider's models.
              if (query || !(e.target instanceof HTMLInputElement) || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return
              e.preventDefault()
              moveTab(e.key === 'ArrowRight' ? 1 : -1)
            }}
          >
            <CommandMenuInput aria-label="Search models" autoFocus value={query} onValueChange={setQuery} placeholder="Search models…" />
            {!q && <PickerTabs tabs={tabs} tab={tab} onTab={setTab} />}
            <CommandList className="max-h-72">
              <CommandEmpty className="px-3 py-3 text-left text-xs text-muted-foreground">{!q && tab === 'favorites' ? 'Star a model to keep it here.' : 'No models match.'}</CommandEmpty>
              <CommandGroup className="p-1">
                {rows.map((e) => (
                  <ModelRow
                    key={e.key}
                    entry={e}
                    current={isCurrent(e)}
                    effort={rowEffort(e)}
                    favorite={favorites.keys.includes(e.key)}
                    disabled={!canPick(e)}
                    onSelect={() => pick(e)}
                    onFavorite={() => favorites.toggle(e.key)}
                  />
                ))}
              </CommandGroup>
            </CommandList>
            <div className="flex flex-col border-t border-border px-3 pt-2.5 pb-3" data-testid="model-footer">
              <div className="flex min-w-0 items-center gap-2">
                <ModelMark entry={{ provider, model: models?.model ?? active?.model }} />
                <span className="min-w-0 flex-1 truncate text-sm text-foreground">{shownLabel}</span>
                {models && provider === 'claude' && <FastModeSetting models={models} offered={fastOffered} fast={fast} />}
              </div>
              {effortNow && <EffortSlider choice={effortNow} disabled={disabled} />}
              {models && !isNewSession && <ModelConfirmation active={active} />}
            </div>
          </Command>
        </PopoverContent>
      </Popover>
    </div>
  )
}

function composerLabel(discussion: boolean | undefined, first: boolean) {
  if (discussion) return 'Side chat message'
  return first ? 'first message' : 'message'
}

function ComposerControls({ attach, action }: { attach?: () => void; action: ReactNode }) {
  return (
    <>
      <div className="absolute bottom-2 left-2">
        <AttachButton disabled={!attach} onClick={() => attach?.()} />
      </div>
      <div className="absolute right-2 bottom-2">{action}</div>
    </>
  )
}

/**
 * The message box: the AI Elements prompt input, copied from the published component (ui.shadcn.com/docs/ai-elements/base/prompt-input,
 * `PromptInputDemo` in @dorks/ui): the box holds the text, attachments and main button on one row; the compact bar below
 * holds where it runs, the model picker (model and effort) and the usage ring, in the new session form and a running chat alike. The main button sends, or stops the agent while it is working. With `environment` it is the "new session" form (the first
 * message also picks the build or repository). Claude's models and efforts are the ones the agent reported; images are attached with the + button, by pasting or by dropping them
 * anywhere in the window (from Finder too: the desktop shell leaves file drops to the page).
 */
export function Composer({
  discussion,
  text,
  setText,
  onSubmit,
  pending,
  disabled,
  repo,
  build,
  environment,
  location,
  local,
  mode,
  placeholder,
  showRepo,
  provider = 'claude',
  setProvider,
  codexEnabled,
  codexHidden,
  openCodeEnabled,
  antigravityEnabled,
  devinEnabled,
  onStop,
  onQueue,
  queued,
  status,
  picker,
  catalog,
  agentLabel,
  upload,
  reply,
  onClearReply,
  focusKey,
  draftKey,
  typeToFocus,
  usage,
  mentions,
  bare,
  tight,
  sendsWhileUploading,
}: {
  /**
   * A dork's chat: one row, attach, the text and the main button, with no bar of agent, model or repository (a dork picks its own).
   * It starts where the thread's bubbles do, after the thread's left rail (`--thread-rail`), so both share one left edge.
   */
  bare?: boolean
  /** A narrow panel's chat: 10px from the panel's edges instead of 20px. */
  tight?: boolean
  discussion?: boolean
  text: string
  setText: (text: string) => void
  /** Resolves once sent; the attachments are cleared then, and kept if it throws or resolves `false`. */
  onSubmit: (images: AttachedImage[]) => void | Promise<unknown>
  /** `onSubmit` takes images still uploading (with `ready`), so a message never waits on its attachments here. */
  sendsWhileUploading?: boolean
  pending: boolean
  disabled?: boolean
  repo?: string
  /** An existing session's build, shown in the bar: its name, or null on the base machine. Undefined: unknown, the repository shows. */
  build?: string | null
  /** The new session form's one chooser: a build (with its repositories) or a repository on the base machine. */
  environment?: EnvironmentChoice
  /** The new session form's Cloud / Local choice (docs/local-dorks.md), when this client may start local sessions. */
  location?: LocationChoice
  /** An existing session that runs on this computer: the bar says so instead of naming a build. */
  local?: boolean
  /** The session's mode (docs/modes.md), set by the workspace: only code asks for a repository. */
  mode?: ModeChoice
  /** The box's hint (default: the mode's, else asks for a code change). */
  placeholder?: string
  /** False for a session with no repository of its own to show (a dork). */
  showRepo?: boolean
  provider?: AgentProvider
  /** Without it the agent is fixed (a running session): the menu shows it but only the effort can change. */
  /** Models known before a session runs, by agent (the owner's Claude and Antigravity lists): the model menu's search finds them. */
  catalog?: Partial<Record<AgentProvider, AgentModelChoice[]>>
  /** Switches the agent, optionally straight to one of its models (a model of another agent picked from the menu). */
  setProvider?: (provider: AgentProvider, choice?: { model?: string; effort?: string }) => void
  /** Codex only shows up as a choice once Dorks is signed in with ChatGPT. Claude Code is the default. */
  codexEnabled?: boolean
  /** Codex is not offered at all: hosted Codex is off (`Settings.codexHosted`) and this is not a local worker. */
  codexHidden?: boolean
  /** OpenCode needs no sign-in of its own: its provider keys (`OPENCODE_API_KEY`, `DEEPSEEK_API_KEY`...) are shared secrets. */
  openCodeEnabled?: boolean
  /** Antigravity signs in with the shared secret `ANTIGRAVITY_OAUTH_TOKEN` (or `GEMINI_API_KEY`); a missing one shows up in the thread. */
  antigravityEnabled?: boolean
  devinEnabled?: boolean
  /** Set while the agent is working: the main button becomes Stop (or Steer now, with something to send). */
  onStop?: () => void
  /** ⌘ Enter (Ctrl Enter): queue the message for when the agent's turn ends, like `onSubmit` otherwise. Without it ⌘ Enter sends. */
  onQueue?: (images: AttachedImage[]) => void | Promise<unknown>
  /** The queued messages, shown as rows in a frame joined to the top of the box. */
  queued?: ReactNode
  /** A line above the box, e.g. the sandbox status. */
  status?: ReactNode
  /** Claude's model and effort. */
  picker?: ModelPicker
  /** What to call the agent's model when there is no picker (Codex). */
  agentLabel?: string
  /** Uploads an attached image, resolving with its server id. Without it nothing can be attached. */
  upload?: (file: File) => Promise<string>
  /** What the next message replies to: a banner above the text, with an X (or Escape) to drop it. */
  reply?: Reply
  onClearReply?: () => void
  /** Puts the cursor in the box on mount and whenever this changes (a new visit to the page), once it is enabled. Not on touch screens, where it would pop the keyboard. */
  focusKey?: string
  /** Keeps the attached images under this key (the text draft's) while the owner visits other chats. */
  draftKey?: string
  /** The page's main composer: typing a character while nothing takes text (focus on the page, a button, the transcript) puts the cursor here, with the character. */
  typeToFocus?: boolean
  /** The usage ring after the model menu (`<UsageMenu />`). */
  usage?: ReactNode
  /** What `/` (skills and commands) and `@` (the repository's files) offer in a menu above the box. */
  mentions?: Mentions
}) {
  const formRef = useRef<HTMLFormElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const textRef = useRef<HTMLTextAreaElement>(null)
  const phone = usePhoneThread()
  const { files, attach, remove, clearSent, ready, uploading, eager } = useAttachments(upload, draftKey)
  const menu = useComposerMenu({ text, setText, textRef, mentions })
  useComposerFocus(textRef, reply, focusKey, disabled, typeToFocus)
  const isNewSession = environment !== undefined
  const locked = !!(pending || disabled)
  const canAttach = !!upload && !locked
  const dragging = useFileDrop(attach, canAttach, formRef)
  const attached = sendsWhileUploading ? eager() : ready.map((f) => ({ id: f.imageId!, name: f.name }))
  const hasContent = hasMessage(text, attached.length, reply)
  const { needsRepo, hint, hasEnvironment } = modeOf(mode, placeholder, environment)
  const canSend = canSubmitDraft(hasContent, uploading && !sendsWhileUploading, locked, hasEnvironment)
  const submit = async (handler = onSubmit) => {
    const sent = files
    try {
      if ((await handler(attached)) === false) return
    } catch {
      return
    }
    clearSent(sent, sendsWhileUploading)
  }
  // The box is one row: attach, the text and the main button. Where it runs, the model and usage sit in a bar under it.
  // The text and attached images align 44px in, past the attach button.
  const inset = 'pr-[50px] pl-[44px]'
  const mainButton = <MainButton onStop={onStop} isNewSession={isNewSession} pending={pending} canSend={canSend} canQueue={Boolean(onQueue)} />
  const repository = <RepositoryControl repo={repo} build={build} environment={environment} disabled={locked} hidden={showRepo === false} needsRepo={needsRepo} local={local} />
  const modelControls = (
    <ModelControls
      provider={provider}
      setProvider={setProvider}
      codexEnabled={codexEnabled}
      codexHidden={codexHidden}
      openCodeEnabled={openCodeEnabled}
      antigravityEnabled={antigravityEnabled}
      devinEnabled={devinEnabled}
      picker={picker}
      agentLabel={agentLabel}
      isNewSession={isNewSession}
      catalog={catalog}
      disabled={menuLocked(pending, disabled, !!setProvider)}
    />
  )
  return (
    // The prompt input is published with an 18px group and pill buttons; the app's 6px radius is lifted for it alone.
    <div className={`mx-auto flex w-full max-w-4xl shrink-0 flex-col gap-4 ${tight ? 'px-2.5 pb-2.5' : bare ? 'pr-5 pb-3 pl-[calc(20px+var(--thread-rail))]' : 'px-5 pb-3'} [--control-radius:18px]`}>
      {status}
      <form
        ref={formRef}
        className="relative"
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault()
          if (canSend) void submit()
        }}
      >
        <input
          ref={fileRef}
          type="file"
          accept={IMAGE_TYPES.join(',')}
          multiple
          className="sr-only"
          tabIndex={-1}
          onChange={(e) => {
            // Copied before the input is cleared: the FileList is live and empties with it.
            attach(Array.from(e.target.files ?? []))
            e.target.value = ''
          }}
        />
        {menu.menu}
        {/* White on the off-white app (light), with the panel's 6% hairline since that pair is under 1.15:1; dark keeps the published fill. */}
        <QueueFrame queued={queued}>
          <InputGroup
            data-dragging={dragging}
            className={`in-data-queue:-mx-px in-data-queue:-mb-px in-data-queue:w-auto data-[dragging=true]:border-ring data-[dragging=true]:ring-[3px] data-[dragging=true]:ring-ring/50 rounded-[16px] has-[textarea]:rounded-[16px] has-[>[data-align=block-start]]:rounded-[16px] has-[>[data-align=block-end]]:rounded-[16px] ${bare ? 'border-(--card-edge) bg-(--composer-fill) dark:border-(--card-edge) dark:bg-(--composer-fill)' : 'border-border bg-white dark:border-transparent dark:bg-input/50'}`}
          >
            {reply && (
              // The reply banner sits 8px inside the box (the buttons' inset), inside its 16px corners.
              <InputGroupAddon align="block-start" className="px-2 pt-2 pb-0">
                <ReplyBanner
                  reply={reply}
                  onClear={() => {
                    onClearReply?.()
                    textRef.current?.focus()
                  }}
                />
              </InputGroupAddon>
            )}
            {files.length > 0 ? (
              // Attached images as plain thumbnails, the text's left edge, no file names: a 112px tile with the image filling it, a hairline
              // drawn inside its edge so a white screenshot keeps its shape, and a remove button in its corner on hover or focus.
              <InputGroupAddon align="block-start" className={`flex-wrap justify-start gap-2 pt-3 pb-0 ${inset}`}>
                <ImageLightbox images={files.map((f) => ({ id: f.key, src: f.preview, alt: f.name }))} label="Attached images">
                  {files.map((file, index) => (
                    <AttachmentTile key={file.key} file={file} index={index} onRemove={() => remove(file.key)} />
                  ))}
                </ImageLightbox>
              </InputGroupAddon>
            ) : null}
            <InputGroupTextarea
              aria-label={composerLabel(discussion, isNewSession)}
              // Not a credential field: keep Safari's and password managers' autofill off it.
              name="prompt"
              autoComplete="off"
              data-1p-ignore
              data-lpignore="true"
              data-form-type="other"
              {...PROSE_INPUT}
              placeholder={hint}
              value={text}
              {...menu.inputProps}
              onChange={(e) => {
                setText(e.target.value)
                menu.track()
              }}
              onSelect={menu.track}
              onBlur={menu.blur}
              onPaste={(e) => {
                const images = Array.from(e.clipboardData.files).filter((f) => f.type.startsWith('image/'))
                if (!upload || !images.length) return
                e.preventDefault()
                attach(images)
              }}
              onKeyDown={(e) => {
                if (menu.onKeyDown(e)) return
                if (e.key === 'Escape' && reply && onClearReply) {
                  e.preventDefault()
                  onClearReply()
                  return
                }
                // On a phone the return key is a new line; only the send button sends.
                if (phone) return
                onEnter(
                  e,
                  () => formRef.current?.requestSubmit(),
                  onQueue,
                  () => canSend && void submit(onQueue),
                )
              }}
              // Read-only, not disabled, while a message is sending: a disabled field drops the cursor, and the owner would have to click back in.
              disabled={disabled}
              readOnly={pending}
              ref={textRef}
              rows={1}
              // A 44px row: 12px above and below a 20px line of 15px text, clear of attach and the main button.
              // In a running chat the controls sit in a row under it, so the text runs from attach's icon (14px in) to the edge.
              className={`max-h-[40vh] min-h-0 py-3 leading-5 md:text-[15px] ${inset}`}
            />
            <ComposerControls attach={canAttach ? () => fileRef.current?.click() : undefined} action={mainButton} />
          </InputGroup>
        </QueueFrame>
        {!bare && (
          // Compact, shared baseline for the repository and model controls. 7px in, so the first control's icon (where it runs,
          // then its repository) is centred under attach's, and 13px from the right, so the usage ring is centred under the main button.
          // A running chat's bar stays one line: where it runs gives way first, the model and usage keep their width.
          <div className={`flex ${isNewSession ? 'flex-wrap' : ''} items-center gap-2 pt-2 pr-[13px] pl-[7px] text-[13px] [--control-radius:6px]`}>
            <div className="flex min-w-0 items-center gap-2 overflow-hidden">
              {location && <LocationMenu choice={location} disabled={locked} />}
              {!discussion && repository}
            </div>
            <div className="ml-auto flex shrink-0 items-center gap-2">
              {!discussion && modelControls}
              {usage}
            </div>
          </div>
        )}
      </form>
    </div>
  )
}

const canSubmitDraft = (hasContent: boolean, uploading: boolean, locked: boolean, hasEnvironment: boolean) => hasContent && !uploading && !locked && hasEnvironment

function useComposerFocus(textRef: RefObject<HTMLTextAreaElement | null>, reply?: Reply, focusKey?: string, disabled?: boolean, typeToFocus?: boolean) {
  // A new reply puts the cursor in the box, ready to answer it.
  useEffect(() => {
    if (reply) textRef.current?.focus()
  }, [reply, textRef])
  useEffect(() => {
    if (focusKey === undefined || disabled || !matchMedia('(hover: hover)').matches) return
    textRef.current?.focus()
  }, [focusKey, disabled, textRef])
  useTypeToFocus(textRef, !!typeToFocus && !disabled)
}

/** Where typing goes already: a field, an editable element, or a dialog or menu (their own keys, type-ahead included). */
function takesKeys(el: Element | null) {
  if (!el || el === document.body) return false
  if (el.closest('[role=dialog], [role=alertdialog], [role=menu], [role=listbox], [role=combobox]')) return true
  return (
    el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || el instanceof HTMLIFrameElement || (el instanceof HTMLElement && el.isContentEditable)
  )
}

/** A printable key pressed with nothing taking text moves the cursor to the end of the box; the key's own input then lands there. */
function useTypeToFocus(textRef: RefObject<HTMLTextAreaElement | null>, enabled: boolean) {
  useEffect(() => {
    if (!enabled) return
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1) return
      const el = textRef.current
      const active = document.activeElement
      if (!el || el === active || takesKeys(active)) return
      // Space presses a focused button or link; only from the page itself does it start a message.
      if (e.key === ' ' && active && active !== document.body) return
      // An open modal (a dialog, a sheet) owns the keyboard even when its focus has left it.
      if (document.querySelector('[role=dialog][aria-modal=true], [role=alertdialog]')) return
      const end = el.value.length
      el.focus()
      el.setSelectionRange(end, end)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [enabled, textRef])
}

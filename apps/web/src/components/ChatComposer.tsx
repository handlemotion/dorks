import { toast } from 'sonner'
import { SessionImage } from './SessionImage'
import {
  ArrowUpIcon,
  BoxIcon,
  ChevronDownIcon,
  CornerDownLeftIcon,
  FolderIcon,
  LaptopIcon,
  LoaderCircleIcon,
  MicFilledIcon,
  PiIcon,
  PlusIcon,
  StopFilledIcon,
  XIcon,
  ZapFilledIcon,
} from '@dorks/ui/icons'
import { Link } from '@tanstack/react-router'
import { KNOWN_CLAUDE_MODELS, LOCATION_NAMES, modelLabel, PREFERRED_CLAUDE_MODEL, PREFERRED_CODEX_MODEL, type AgentModelChoice, type DorkLocation } from '@dorks/shared'
import { machineBar, type MachineNow } from '../lib/machineBar'
import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type RefObject, type ReactNode, type UIEvent } from 'react'
import { useOptionalDorksClient } from '@dorks/client/react'
import { MENU_POPUP_CLASS } from '@dorks/ui/dropdown-menu'
import { Command, CommandEmpty, CommandGroup, CommandItem, CommandMenuInput, CommandList } from '@dorks/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@dorks/ui/popover'
import { Switch } from '@dorks/ui/switch'
import { LOGOS, Logo } from '@dorks/ui/logo'
import { ClaudeAI, CodexLight, GoogleAntigravity, OpenAILight, OpenCodeLight } from '@ridemountainpig/svgl-react'
import { OwnerAvatar, ownerOf, REPO_ITEM } from './RepoAvatar'
import { EnvironmentPicker, type EnvironmentChoice } from './EnvironmentPicker'
import { HERE, LOCATION_ICONS, LocationMenu, type LocationChoice } from './LocationMenu'
import { MODE_HINTS, type ModeChoice } from './ModeMenu'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from '@dorks/ui/input-group'
import { KeyHints } from './Keys'
import { Tip } from './Tip'
import { ImageLightbox, ImageTrigger } from './ImageLightbox'
import { ReplyBanner, SEND_KEY } from './Reply'
import { useComposerMenu, type Mentions } from './ComposerMenu'
import { mentionRanges, repoTarget, sendToTarget, showMentions, storeMentions, type MentionRange, type MentionTarget } from '../lib/mentionTokens'
import { sendAction, type SendAction, type SendContext } from '../lib/sendRouting'
import { addDropZone, dropZoneFor } from '../lib/fileDrop'
import type { Reply } from '../lib/reply'
import { usePhoneThread } from '../phone/context'
import { rememberEffort, startingEffort } from '../lib/effort'
import { PROSE_INPUT } from '@/lib/proseInput'
import { useDictation } from '../lib/dictation/useDictation'
import { DictateHint, DictationBar, DictationConnect, DictationNotice } from './Dictation'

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
 * Set 8px from the label (6px crowded the name). OpenCode's logo is a frame on a tile, so only the frame is kept.
 */
function ProviderMark({ provider, model }: { provider: AgentProvider; model?: string }) {
  if (provider === 'devin') return <Logo {...LOGOS.devin} className="me-0.5 size-3.5 shrink-0 dark:invert" />
  if (provider === 'pi') return <PiIcon aria-hidden className="me-0.5 size-3.5 shrink-0" />
  const gpt = provider === 'codex' && !!model
  const Mark = provider === 'codex' ? (gpt ? OpenAILight : CodexLight) : provider === 'opencode' ? OpenCodeLight : provider === 'antigravity' ? GoogleAntigravity : ClaudeAI
  return (
    <span aria-hidden className={`me-0.5 flex size-3.5 shrink-0 items-center justify-center ${provider === 'opencode' ? '[&_path:not(:last-child)]:hidden' : ''}`}>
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

/** An attached image: shown at once from a local object URL while it uploads; `imageId` is the server's once it has, and `url` its address there. */
type Pending = { key: string; name: string; preview: string; state: 'uploading' | 'done' | 'error'; imageId?: string; url?: string }
/**
 * What a sent message names: the server ids of its attached images. From a composer that `sendsWhileUploading`, an image still on its
 * way has a stand-in `id` and `ready`, which resolves its server id; `preview` is its local copy.
 */
export type AttachedImage = { id: string; name: string; preview?: string; ready?: Promise<string> }
/** The markdown that puts attached images in a message; the chat shows them as thumbnails and the agent gets them as images. */
export const withImages = (text: string, images: AttachedImage[]) => [text.trim(), ...images.map((i) => `![${i.name.replace(/[[\]\n]/g, ' ')}](dorks-image:${i.id})`)].filter(Boolean).join('\n\n')
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
const MAX_IMAGE = 8 * 1024 * 1024

/**
 * The images attached to each composer's next message, by draft key (a chat's id, `new` for the new session form): kept outside the
 * component like the text draft, so they are still attached after visiting another chat, and an upload that ends meanwhile still lands
 * in its own draft. The uploaded ones are saved too, so a reload keeps them (shown from the server: local previews end with the page).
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
const IMAGES_PREFIX = 'dorks.draft-images.'
/** Starts the key of a composer without a draft: its images are never saved. */
const OWN = 'own:'

function savedImages(key: string): Pending[] {
  if (key.startsWith(OWN)) return NO_FILES
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(IMAGES_PREFIX + key) ?? '[]')
    if (!Array.isArray(saved)) return NO_FILES
    return (saved as Partial<Pending>[]).flatMap((f) =>
      f && f.key && f.imageId && f.url ? [{ key: f.key, name: f.name ?? 'Image', preview: f.url, url: f.url, imageId: f.imageId, state: 'done' as const }] : [],
    )
  } catch {
    return NO_FILES
  }
}

function saveImages(key: string, files: Pending[]) {
  if (key.startsWith(OWN)) return
  try {
    const done = files.filter((f) => f.imageId && f.url).map(({ key, name, imageId, url }) => ({ key, name, imageId, url }))
    if (done.length) localStorage.setItem(IMAGES_PREFIX + key, JSON.stringify(done))
    else localStorage.removeItem(IMAGES_PREFIX + key)
  } catch {
    // Storage full or disabled: they still hold for as long as the app runs.
  }
}

/** The images of a draft, read from storage the first time. */
export function draftFiles(key: string): Pending[] {
  let files = attachmentDrafts.get(key)
  if (!files) attachmentDrafts.set(key, (files = savedImages(key)))
  return files
}

function updateDraft(key: string, next: (current: Pending[]) => Pending[]) {
  const files = next(draftFiles(key))
  attachmentDrafts.set(key, files)
  saveImages(key, files)
  draftListeners.forEach((listener) => listener())
}

/**
 * Attaches images already on the server (a queued message taken back into the composer) to `draftKey`'s next message, after the ones
 * attached there; `preview` is the server's image URL.
 */
export function restoreAttachments(draftKey: string, images: { id: string; name: string; preview: string }[]) {
  if (!images.length) return
  updateDraft(draftKey, (current) => [...current, ...images.map((i) => ({ key: crypto.randomUUID(), name: i.name, preview: i.preview, url: i.preview, state: 'done' as const, imageId: i.id }))])
}

/** Images attached to the next message: added, uploaded at once, removed, and cleared once sent. Kept per `draftKey` across visits. */
export function useAttachments(upload: ((file: File) => Promise<string>) | undefined, draftKey: string | undefined) {
  const ownKey = OWN + useId()
  const key = draftKey ?? ownKey
  const client = useOptionalDorksClient()
  const files = useSyncExternalStore(subscribeDrafts, () => draftFiles(key))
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
        (imageId) => setFiles((current) => current.map((f) => (f.key === key ? { ...f, state: 'done', imageId, url: client?.actions.imageUrl(imageId, 160) } : f))),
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
export function useFileDrop(attach: (files: File[]) => void, enabled: boolean, formRef: RefObject<HTMLFormElement | null>) {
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
export function AttachmentTile({ file, index, onRemove }: { file: Pending; index: number; onRemove: () => void }) {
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

/** Apple platforms write ⌘; the rest Ctrl. */
const MOD_GLYPH = SEND_KEY === '⌘' ? '⌘' : 'Ctrl'

/**
 * The composer's controls: small bordered buttons, all one height, radius and border (the secondary recipe), raised off the field by a
 * hairline, with no shadow, and one 8px radius. Pressing squeezes them; hover is colour only. The primary is the dark fill.
 */
const BUTTON =
  'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-[8px]! border px-2.5 text-[13px] font-medium tracking-[-0.01em] whitespace-nowrap outline-none select-none transition-[background-color,border-color,color,transform] duration-150 ease-[cubic-bezier(.23,1,.32,1)] active:scale-[.97] focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 motion-reduce:transition-none motion-reduce:active:scale-100 [&_svg:not([class*=size-])]:size-3.5 [&_svg]:shrink-0'
export const COMPOSER_SECONDARY = `${BUTTON} border-black/[0.09] bg-transparent text-foreground hover:bg-black/[0.03] dark:border-white/[0.1] dark:hover:bg-white/[0.05]`
/** A button ending in a key chip: the chip sits as far from the right edge as from the top and bottom, 8px from the label. */
const WITH_CHIP = 'gap-2 ps-2 pe-1 @max-[440px]/composer:pe-2'
/** Round icon-only buttons in the composer: `+` is a 28px circle, and the primary send/dictate/stop button is a 32×28 full pill. */
const ROUND_BUTTON =
  'inline-flex h-7 shrink-0 items-center justify-center rounded-full! border-0 p-0 outline-none select-none transition-[background-color,color,transform] duration-150 ease-[cubic-bezier(.23,1,.32,1)] active:scale-[.96] focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none motion-reduce:transition-none motion-reduce:active:scale-100 [&_svg]:shrink-0'
const CIRCLE_MUTED = `${ROUND_BUTTON} w-7 bg-foreground/[0.06] text-muted-foreground hover:bg-foreground/[0.1] hover:text-foreground disabled:opacity-50`
const CIRCLE_PRIMARY = `${ROUND_BUTTON} w-10 bg-foreground text-background hover:bg-foreground/88 disabled:bg-foreground/[0.07] disabled:text-foreground/40`

/** A button's key hint: ↵ or ⌘↵ (Ctrl↵) in a small chip, dropped when the composer is narrow. */
function KeyChip({ mod, primary }: { mod?: boolean; primary?: boolean }) {
  return (
    <span
      aria-hidden
      className={`inline-flex h-[18px] items-center gap-0.5 rounded-[4px] px-1 text-[11px] leading-none @max-[440px]/composer:hidden ${primary ? 'bg-background/15 text-background/75 in-disabled:bg-foreground/[0.06] in-disabled:text-foreground/35' : 'bg-foreground/[0.06] text-muted-foreground'}`}
    >
      {mod && <span>{MOD_GLYPH}</span>}
      <CornerDownLeftIcon className="size-3!" />
    </span>
  )
}

/** Attach: a perfectly round `+`, the row's left control. */
function AttachButton({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
  return (
    <Tip label="Attach images">
      <button type="button" className={CIRCLE_MUTED} aria-label="Attach images" disabled={disabled} onClick={onClick}>
        <PlusIcon className="size-3.5!" />
      </button>
    </Tip>
  )
}

/** The second way to send, beside the primary: "Send to <name>", to the worker or dork the draft mentions. */
export type SecondarySend = { label: string; onSend: (images: AttachedImage[]) => void | Promise<unknown> }

/** The secondary send: a white bordered button with its ⌘↵ hint. On a narrow composer it says "To <name>" and drops the hint. */
function SecondaryButton({ secondary, disabled, onClick }: { secondary: SecondarySend; disabled: boolean; onClick: () => void }) {
  return (
    <Tip label={<KeyHints hints={[[secondary.label, ['mod', 'Enter']]]} />}>
      {/* A long name shrinks the button, never the row: at most 18rem, or 40% of a narrow composer, with the name cut short. */}
      <button
        type="button"
        data-testid="composer-secondary"
        className={`${COMPOSER_SECONDARY} ${WITH_CHIP} min-w-0 max-w-[min(18rem,40%)] shrink!`}
        aria-label={secondary.label}
        disabled={disabled}
        onClick={onClick}
      >
        <span className="min-w-0 truncate @max-[400px]/composer:hidden">{secondary.label}</span>
        <span className="hidden min-w-0 truncate @max-[400px]/composer:inline">{secondary.label.replace(/^Send to/, 'To')}</span>
        <KeyChip mod />
      </button>
    </Tip>
  )
}

/**
 * The primary round circle: Stop while the agent works and the box is empty; Dictate when the box is empty and dictation is
 * offered; else an icon-only Send/Start arrow.
 */
function PrimaryButton({
  label,
  busy,
  canQueue,
  pending,
  canSend,
  locked,
  dictation,
  onStop,
}: {
  label: string
  busy: boolean
  canQueue: boolean
  pending: boolean
  canSend: boolean
  locked: boolean
  dictation: ReturnType<typeof useDictation>
  onStop?: () => void
}) {
  // While the agent works and there is nothing to send, the same circle stops it.
  if (onStop && !canSend) {
    return (
      <Tip label="Stop agent">
        <button type="button" data-testid="composer-primary" className={CIRCLE_PRIMARY} aria-label="Stop agent" onClick={onStop}>
          <StopFilledIcon className="size-3.5!" />
        </button>
      </Tip>
    )
  }
  // When empty and dictation is available, the primary circle starts dictation.
  if (!canSend && !pending && dictation.offered) {
    return (
      <Tip label={<DictateHint dictation={dictation} />}>
        <button type="button" data-dictation-trigger data-testid="composer-primary" className={CIRCLE_PRIMARY} aria-label="Dictate" disabled={locked} onClick={dictation.start}>
          <MicFilledIcon className="size-3.5!" />
        </button>
      </Tip>
    )
  }
  const hints: [string, string[]][] =
    busy && canQueue
      ? [
          ['Send now', ['Enter']],
          ['Queue for after this turn', ['alt', 'Enter']],
        ]
      : [[label, ['Enter']]]
  return (
    <Tip label={<KeyHints hints={hints} />}>
      <button type="submit" data-testid="composer-primary" className={CIRCLE_PRIMARY} aria-label={label === 'Send' ? 'Send message' : label} disabled={!canSend}>
        {pending ? <LoaderCircleIcon className="size-3.5! animate-spin" /> : <ArrowUpIcon className="size-3.5!" />}
      </button>
    </Tip>
  )
}

/** Whether the session needs a repository, and the box's hint: the caller's, else what the mode's agent is asked for. */
export function modeOf(mode: ModeChoice | undefined, placeholder: string | undefined, environment: EnvironmentChoice | undefined) {
  const needsRepo = !mode || mode.value === 'code'
  return {
    needsRepo,
    hint: placeholder ?? MODE_HINTS[mode?.value ?? 'code'],
    hasEnvironment: !environment || !needsRepo || !!environment.value.noProject || !!environment.value.repo.trim(),
  }
}

/** Where the session runs: the environment chooser for a new session, else its build (or, without one known, its repository). */
export function RepositoryControl({
  repo,
  build,
  environment,
  disabled,
  hidden,
  needsRepo,
  local,
  machine,
}: {
  repo?: string
  build?: string | null
  /** The box's size now (Grow on Demand), shown beside the build's name. */
  machine?: MachineNow | null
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
    const bar = machineBar(name, machine)
    const title = [name, repo, bar.title].filter(Boolean)
    return (
      <span title={title.length > 1 ? title.join(', ') : name} data-testid="chat-build" className="flex h-7 min-w-0 items-center gap-1.5 px-2 text-[13px] text-muted-foreground">
        <BoxIcon className="size-3.5 shrink-0" />
        <span className="max-w-48 truncate">{bar.text}</span>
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
export const hasMessage = (text: string, images: number, reply?: Reply) => text.trim().length > 0 || images > 0 || !!reply?.note?.trim()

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

/** The model the picker's trigger names: the short list's name for it ("Gemini Neon"), else the agent's own name or the chosen one's. */
export function pickedModelName(provider: AgentProvider, picker: ModelPicker | undefined, catalog: Partial<Record<AgentProvider, AgentModelChoice[]>> = {}, agentLabel?: string) {
  const { models, choices, active, label } = modelMenuState(provider, picker, agentLabel)
  return curated(geminiKnown(provider, choices, catalog), claudeKnown(provider, choices, catalog)).find(modelSelection(provider, models, choices, active))?.name ?? label
}

/** A model in the menu: an agent and one of its models (none: the agent's own default). The effort it starts at is `startingEffort`'s. */
type ModelEntry = { key: string; provider: AgentProvider; model?: string; name: string; detail?: string }

/**
 * The menu's short list, in this order: the owner's pick across the agents. Everything else (older Claude models, every Antigravity and
 * OpenCode model the agent reported, the ChatGPT plan's Codex models) is one search away. Two Codex models are
 * named here for a first session, before any Codex session has listed the plan's; one the plan cannot use pauses the session and asks
 * for another. Claude's versions are not written here: `curated` names them from the list the server or the session reports, so an
 * installed Mac app shows a new version without an update.
 */
const CURATED: ModelEntry[] = [
  { key: 'claude:opus', provider: 'claude', model: 'opus', name: claudeName('opus', KNOWN_CLAUDE_MODELS) },
  { key: 'codex:gpt-6.2-sol', provider: 'codex', model: 'gpt-6.2-sol', name: 'GPT Sol 6.2' },
  { key: 'claude:fable', provider: 'claude', model: 'fable', name: claudeName('fable', KNOWN_CLAUDE_MODELS) },
  // Antigravity's effort is part of the slug: these name the family, and `curated` fills in the effort it starts at.
  { key: 'antigravity:gemini-4-carbon', provider: 'antigravity', model: 'gemini-4-carbon', name: 'Gemini Carbon' },
  { key: 'antigravity:gemini-4-neon', provider: 'antigravity', model: 'gemini-4-neon', name: 'Gemini Neon' },
  { key: 'devin:default', provider: 'devin', name: 'Devin' },
  { key: 'claude:sonnet', provider: 'claude', model: 'sonnet', name: claudeName('sonnet', KNOWN_CLAUDE_MODELS) },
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

/** The Claude models known: a running Claude session's own (what its CLI really runs), else the list the server gave. */
const claudeKnown = (provider: AgentProvider, choices: AgentModelChoice[], catalog?: Partial<Record<AgentProvider, AgentModelChoice[]>>) =>
  provider === 'claude' && choices.length ? choices : (catalog?.claude ?? [])

/** A Claude alias's name with its version (`opus` is "Claude Opus 5.6"), from `known`, else from the models this build knows. */
function claudeName(alias: string, known: readonly AgentModelChoice[]): string {
  const choice = known.find((c) => c.model === alias) ?? KNOWN_CLAUDE_MODELS.find((c) => c.model === alias)
  const name = choice ? modelLabel(choice) : alias
  return alias === PREFERRED && !name.startsWith('Claude ') ? `Claude ${name}` : name
}

/** The short list with Claude's current versions, and each Antigravity family on the slug for the effort it starts at, named in grey beside it. */
function curated(gemini: readonly AgentModelChoice[], claude: readonly AgentModelChoice[]): ModelEntry[] {
  return CURATED.map((e) => {
    if (e.provider === 'claude' && e.model) return { ...e, name: claudeName(e.model, claude) }
    if (e.provider !== 'antigravity' || !e.model) return e
    const effort = startingEffort('antigravity', e.model, geminiEfforts(e.model, gemini)) ?? 'medium'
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

/** Fast mode, on the Claude models that offer it: a switch beside the chosen model's name. */
function FastModeSetting({ models, fast }: { models: ModelPicker; fast: boolean }) {
  return (
    <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
      <ZapFilledIcon aria-hidden className="size-3" />
      Fast
      <Switch size="sm" checked={fast} onCheckedChange={(on) => models.onChange(models.model, models.effort, on)} aria-label="Fast mode" />
    </label>
  )
}

/** The providers the picker has a tab for, connected or not, in this order. */
const PICKER_PROVIDERS: AgentProvider[] = ['claude', 'codex', 'antigravity', 'opencode', 'devin']
/** A tab's name: the company whose models it lists. */
const PROVIDER_NAMES: Record<AgentProvider, string> = { claude: 'Anthropic', codex: 'OpenAI', antigravity: 'Google', opencode: 'OpenCode', devin: 'Devin', pi: 'Pi' }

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
 * The picker's tabs, one per provider with its logo; a provider that is not connected has its logo faded. Left and Right move between
 * them, from the search field too while it is empty.
 */
function PickerTabs({ tabs, tab, onTab, connected }: { tabs: AgentProvider[]; tab: AgentProvider; onTab: (tab: AgentProvider) => void; connected: (p: AgentProvider) => boolean }) {
  return (
    <div role="tablist" aria-label="Providers" className="flex items-center gap-1 px-2 pt-1.5">
      {tabs.map((t) => {
        const on = t === tab
        const name = connected(t) ? PROVIDER_NAMES[t] : `${PROVIDER_NAMES[t]} (not connected)`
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
              className={`flex size-8 items-center justify-center rounded-[8px] outline-none transition-colors duration-100 focus-visible:ring-2 focus-visible:ring-ring/50 motion-reduce:transition-none ${on ? 'bg-brand/12' : 'hover:bg-foreground/[0.05]'}`}
            >
              <span className={connected(t) || on ? '' : 'opacity-45 grayscale'}>
                <ModelMark entry={{ provider: t, model: t === 'codex' ? 'gpt' : undefined }} />
              </span>
            </button>
          </Tip>
        )
      })}
    </div>
  )
}

/** One model in the picker: its name (and logo in search results, where providers mix); hovered or reached by the arrows, the effort it runs at. */
function ModelRow({ entry, current, effort, mark, onSelect }: { entry: ModelEntry; current: boolean; effort?: string; mark: boolean; onSelect: () => void }) {
  return (
    <CommandItem value={entry.key} data-checked={current ? 'true' : undefined} onSelect={onSelect} className={REPO_ITEM} title={entry.model}>
      {mark && <ModelMark entry={entry} />}
      <span className="min-w-0 flex-1 truncate">{entry.name}</span>
      {effort && (
        <span
          className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground opacity-0 transition-opacity duration-100 group-hover/command-item:opacity-100 group-data-selected/command-item:opacity-100 motion-reduce:transition-none"
          data-row-effort
        >
          {effortName(effort)}
          <EffortMeter effort={effort} />
        </span>
      )}
    </CommandItem>
  )
}

/**
 * The chosen model's effort: a segment for each effort it offers, all one width so the names never move, the chosen one tinted. Left and
 * Right (or Down and Up), Home and End move it; a click picks one.
 */
function EffortSegments({ choice, disabled }: { choice: EffortChoice; disabled: boolean }) {
  const { efforts, effort, set } = choice
  const last = efforts.length - 1
  const found = efforts.indexOf(effort ?? '')
  const index = found >= 0 ? found : Math.max(0, efforts.indexOf('medium'))
  const go = (i: number, group?: HTMLElement) => {
    const at = Math.min(last, Math.max(0, i))
    const next = efforts[at]
    if (next && next !== effort) set(next)
    group?.querySelector<HTMLElement>(`[data-effort-index="${at}"]`)?.focus()
  }
  const keys: Record<string, number> = { ArrowLeft: index - 1, ArrowDown: index - 1, ArrowRight: index + 1, ArrowUp: index + 1, Home: 0, End: last }
  return (
    <div
      role="radiogroup"
      aria-label="Effort"
      aria-disabled={disabled || undefined}
      data-testid="effort-control"
      className={`relative grid rounded-[8px] bg-foreground/[0.05] p-0.5 ${disabled ? 'opacity-50' : ''}`}
      style={{ gridTemplateColumns: `repeat(${efforts.length}, minmax(0, 1fr))` }}
      onKeyDown={(e) => {
        const next = keys[e.key]
        if (next === undefined || disabled) return
        e.preventDefault()
        e.stopPropagation()
        go(next, e.currentTarget)
      }}
    >
      <span
        aria-hidden
        className="absolute inset-y-0.5 left-0.5 rounded-[6px] bg-brand/12 transition-transform duration-150 ease-out motion-reduce:transition-none"
        style={{ width: `calc((100% - 4px) / ${efforts.length})`, transform: `translateX(${index * 100}%)` }}
      />
      {efforts.map((e, i) => (
        <button
          key={e}
          type="button"
          role="radio"
          aria-checked={i === index}
          tabIndex={i === index ? 0 : -1}
          disabled={disabled}
          data-effort-index={i}
          onClick={() => go(i)}
          className={`relative h-7 rounded-[6px] px-1 text-xs whitespace-nowrap outline-none transition-colors duration-100 focus-visible:ring-2 focus-visible:ring-ring/50 motion-reduce:transition-none ${i === index ? 'font-medium text-brand' : 'text-muted-foreground hover:text-foreground'}`}
        >
          {effortName(e)}
        </button>
      ))}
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
function ModelMenuTrigger({
  provider,
  model,
  label,
  effort,
  fast,
  disabled,
  pill,
}: {
  provider: AgentProvider
  model?: string
  label: string
  effort?: string
  fast: boolean
  disabled: boolean
  pill?: boolean
}) {
  const name = `Model: ${label}${effort ? `, ${effortName(effort).toLowerCase()} effort` : ''}${fast ? ', fast mode' : ''}`
  return (
    <PopoverTrigger
      disabled={disabled}
      render={
        pill ? (
          // The composer's pill: the provider's logo, the model, its effort in grey and a chevron that turns over while the picker is open.
          <button
            type="button"
            aria-label={name}
            title={label}
            data-model-trigger
            className={`${COMPOSER_SECONDARY} min-w-0 shrink gap-1.5 ps-[5px] pe-1.5 [&>span:first-child]:size-4 [&>span:first-child]:me-0 [&>svg:last-child]:text-muted-foreground [&>svg:last-child]:transition-transform [&>svg:last-child]:duration-150 data-[popup-open]:[&>svg:last-child]:rotate-180 motion-reduce:[&>svg:last-child]:transition-none`}
          />
        ) : (
          <InputGroupButton
            size="sm"
            variant="ghost"
            aria-label={name}
            title={label}
            className="h-7 min-w-0 shrink gap-1.5 rounded-[8px]! border-0 bg-transparent px-2 text-[13px] font-medium text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground [&>svg:last-child]:transition-transform [&>svg:last-child]:duration-150 data-[popup-open]:[&>svg:last-child]:rotate-180 motion-reduce:transition-none motion-reduce:[&>svg:last-child]:transition-none"
            data-model-trigger
          />
        )
      }
    >
      <ModelTriggerLabel provider={provider} model={model} label={label} />
      {effort && <span className="shrink-0 text-muted-foreground @max-[420px]/composer:hidden">{effortName(effort)}</span>}
      {fast && <ZapFilledIcon className="text-muted-foreground" />}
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

/** A provider that is not connected: its tab lists no models, only this Connect button (Settings › Connections). */
function TabConnect({ tab, onConnect }: { tab: AgentProvider; onConnect: () => void }) {
  return (
    <div className="flex items-center gap-2 px-3 pb-2 text-xs text-muted-foreground" data-testid="picker-connect">
      <span className="min-w-0 flex-1">{PROVIDER_NAMES[tab]} isn’t connected.</span>
      <Link
        to="/settings/$page"
        params={{ page: 'connections' }}
        onClick={onConnect}
        className="inline-flex h-7 shrink-0 items-center rounded-[8px] bg-brand px-2.5 text-xs font-medium text-brand-foreground outline-none hover:bg-brand/90 focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        Connect
      </Link>
    </div>
  )
}

/** Under the list: the chosen model's effort as segments, and fast mode on a Claude model that offers it (`models` only for Claude). */
function PickerFooter({ models, fastOffered, fast, effort, disabled }: { models?: ModelPicker; fastOffered: boolean; fast: boolean; effort?: EffortChoice; disabled: boolean }) {
  const fastShown = !!models && fastOffered
  if (!effort && !fastShown) return null
  return (
    <div className="flex flex-col gap-1.5 px-3 pt-1 pb-3" data-testid="model-footer">
      <div className="flex h-6 items-center text-xs text-muted-foreground">
        <span className="flex-1">{effort ? 'Effort' : ''}</span>
        {fastShown && <FastModeSetting models={models} fast={fast} />}
      </div>
      {effort && <EffortSegments choice={effort} disabled={disabled} />}
    </div>
  )
}

/**
 * The model picker: a search field, a tab per provider (one not connected shows a Connect button instead of its models), the models of
 * the chosen tab (each with the effort it runs at on hover), and under them the effort as segments and fast mode. Only models that can be
 * picked are listed. With `setProvider` (a new session, or a dork, which moves to another runtime from its next message: dorkModel.ts)
 * any connected provider's model can be picked; without it (a running worker) only its own agent's, under its one tab.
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
  catalog = {},
  disabled,
  pill,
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
  /** Drawn as the composer's bordered pill. */
  pill?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [tab, setTab] = useState<AgentProvider>(provider)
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
  // Another agent's model only where the agent can change (setProvider), and only a connected one.
  const canPick = (e: ModelEntry) => isCurrent(e) || (e.provider === provider ? !!models : !!setProvider && enabled[e.provider])
  const effortNow = effortChoice(provider, models, choices, catalog, active)
  // Codex is hidden where it cannot run at all (a cloud without it); a provider that is only not connected keeps its tab, greyed.
  const offered = (p: AgentProvider) => p !== 'codex' || !codexHidden || provider === 'codex'
  const short = curated(geminiKnown(provider, choices, catalog), claudeKnown(provider, choices, catalog)).filter((entry) => offered(entry.provider))
  const selected = short.find(isCurrent)
  const shownLabel = selected ? selected.name : label
  const q = query.trim().toLowerCase()
  const { own, entries, pool } = menuEntries({ provider, setProvider, models, choices, short, catalog, q })
  // A session that keeps its agent has that agent's tab alone; one that can switch has a tab per provider, connected or not.
  const tabs = own ? [provider] : [...new Set([...PICKER_PROVIDERS, provider])].filter(offered)
  const connected = (p: AgentProvider) => p === provider || enabled[p]
  // Never a row that cannot be picked: a provider that is not connected shows Connect instead of its models.
  const rows = (q ? entries : pool.filter((e) => e.provider === tab)).filter(canPick)
  const connect = !q && !connected(tab)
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
        <ModelMenuTrigger provider={provider} model={models?.model ?? active?.model} label={shownLabel} effort={effortNow?.effort} fast={fast} disabled={disabled} pill={pill} />
        <PopoverContent align={pill ? 'start' : 'end'} className={`${MENU_POPUP_CLASS} w-[24rem] gap-0 p-0 ring-0`} data-testid="model-picker">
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
            {!q && tabs.length > 1 && <PickerTabs tabs={tabs} tab={tab} onTab={setTab} connected={connected} />}
            <CommandList className="max-h-72">
              {!connect && <CommandEmpty className="px-3 py-3 text-left text-xs text-muted-foreground">{q ? 'No models match.' : 'No models listed yet.'}</CommandEmpty>}
              <CommandGroup className="p-1">
                {rows.map((e) => (
                  <ModelRow key={e.key} entry={e} current={isCurrent(e)} effort={rowEffort(e)} mark={!!q} onSelect={() => pick(e)} />
                ))}
              </CommandGroup>
            </CommandList>
            {connect && <TabConnect tab={tab} onConnect={() => setOpen(false)} />}
            <PickerFooter models={provider === 'claude' ? models : undefined} fastOffered={fastOffered} fast={fast} effort={effortNow} disabled={disabled} />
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

/**
 * The message box: the AI Elements prompt input, copied from the published component (ui.shadcn.com/docs/ai-elements/base/prompt-input,
 * `PromptInputDemo` in @dorks/ui): the box holds the text, attachments and main button on one row; the compact bar below
 * holds where it runs, the model picker (model and effort) and the usage ring, in the new session form and a running chat alike. The main button sends, or stops the agent while it is working. With `environment` it is the "new session" form (the first
 * message also picks the build or repository). Claude's models and efforts are the ones the agent reported; images are attached with the + button, by pasting or by dropping them
 * anywhere in the window (from Finder too: the desktop shell leaves file drops to the page). The mic beside the main button dictates
 * into the box (docs/dictation.md): while it records, the row under the text is Cancel, the live waveform and Accept.
 */
export function Composer({
  kind = 'default',
  discussion,
  text,
  setText,
  onSubmit,
  pending,
  disabled,
  repo,
  locationKind,
  build,
  machine,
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
  sendTo,
  mentions,
  bare,
  tight,
  flush,
  sendsWhileUploading,
}: {
  /**
   * `open`: single-row composer for an open chat, with repository, environment, branch and model metadata underneath.
   * `default`: stacked textarea with its control row (for a new session, metadata sits underneath too).
   */
  kind?: 'default' | 'open'
  /**
   * A dork's chat: one row, attach, the text and the main button, with no bar of agent, model or repository (a dork picks its own).
   * It starts where the thread's bubbles do, after the thread's left rail (`--thread-rail`), so both share one left edge.
   */
  bare?: boolean
  /** A narrow panel's chat: 10px from the panel's edges instead of 20px. */
  tight?: boolean
  /** Fill the parent column with no outer horizontal/bottom padding or max-width cap (the new worker page). */
  flush?: boolean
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
  /** Where the open session runs (`cloud`, `mac`, `local`), shown in the metadata row under the single-row composer. */
  locationKind?: DorkLocation
  /** An existing session's build, shown in the bar: its name, or null on the base machine. Undefined: unknown, the repository shows. */
  build?: string | null
  /** The size its box is on now (Grow on Demand), shown beside the build's name. */
  machine?: MachineNow | null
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
  /** ⌥ Enter (Alt Enter), and ⌘ Enter without a mention: queue the message for when the agent's turn ends. Given only while a turn runs. */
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
  /**
   * Sends the text to the worker or dork it mentions instead of this chat. With it, a draft that mentions one gets a second button,
   * "Send to <name>" (⌘ Enter); a draft with no mention has only the primary.
   */
  sendTo?: (target: MentionTarget) => SecondarySend['onSend']
  /** What `/` (skills and commands) and `@` (workers, dorks and the repository's files) offer in a menu at the caret. */
  mentions?: Mentions
}) {
  const formRef = useRef<HTMLFormElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const textRef = useRef<HTMLTextAreaElement>(null)
  const phone = usePhoneThread()
  const { files, attach, remove, clearSent, ready, uploading, eager } = useAttachments(upload, draftKey)
  const tokens = useMentionText(text, setText, mentions)
  const menu = useComposerMenu({ text: tokens.shown, setText: tokens.setShown, textRef, mentions })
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
  const dictation = useDictation({ text: tokens.shown, setText: tokens.setShown, textRef, disabled: locked, main: typeToFocus })
  const secondary = mentionSend(tokens.ranges, sendTo)
  const { routing, primary, send } = useSendRouting({ onQueue, onStop, secondary, isNewSession, canSend, submit })
  // Where it runs is chosen only in a form that starts a session: a running chat's build and usage are in its header.
  const repository = <RepositoryControl repo={repo} build={build} machine={machine} environment={environment} disabled={locked} hidden={showRepo === false} needsRepo={needsRepo} local={local} />
  const properties = isNewSession && <NewSessionProperties location={location} disabled={locked} repository={discussion ? null : repository} />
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
  const isOpen = kind === 'open'
  const metaOutside = isNewSession || isOpen
  const textClass = fieldText(isOpen, isNewSession)
  const textarea = (
    <div className={`relative grid min-w-0 grid-cols-[minmax(0,1fr)] ${isOpen ? 'flex-1' : 'w-full'}`}>
      <MentionChips shown={tokens.shown} ranges={tokens.ranges} chipsRef={tokens.chipsRef} textClass={textClass} />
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
        value={tokens.shown}
        {...menu.inputProps}
        onChange={(e) => {
          tokens.setShown(e.target.value)
          menu.track()
        }}
        onScroll={tokens.syncScroll}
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
          if (tokens.onKeyDown(e)) return
          if (e.key === 'Escape' && reply && onClearReply) {
            e.preventDefault()
            onClearReply()
            return
          }
          // On a phone the return key is a new line; only the send button sends.
          if (!phone) sendOnKey(e, routing, send)
        }}
        // Read-only, not disabled, while a message is sending: a disabled field drops the cursor, and the owner would have to click back in.
        // Read-only while dictating too: the transcript is being written into it.
        disabled={disabled}
        readOnly={pending || dictation.recording}
        ref={textRef}
        rows={isNewSession ? 2 : 1}
        className={`relative max-h-[40vh] min-w-0 ${textClass}${isOpen ? ' placeholder:truncate placeholder-shown:truncate' : ''}`}
      />
    </div>
  )
  const attachClick = canAttach ? () => fileRef.current?.click() : undefined
  return (
    // One rounded field: the text on top, a row of controls under it (or one single row for open chats, with metadata underneath).
    <div data-composer-kind={kind} className={composerFrameClass({ flush, tight, bare, isOpen })}>
      {status}
      <form
        ref={formRef}
        className="relative"
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault()
          send('send')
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
            className={`in-data-queue:-mx-px in-data-queue:-mb-px in-data-queue:w-auto data-[dragging=true]:border-ring data-[dragging=true]:ring-[3px] data-[dragging=true]:ring-ring/50 h-auto rounded-[16px] has-[textarea]:rounded-[16px] has-[>[data-align=block-start]]:rounded-[16px] has-[>[data-align=block-end]]:rounded-[16px] ${bare ? 'border-(--card-edge) bg-(--composer-fill) dark:border-(--card-edge) dark:bg-(--composer-fill)' : 'border-border bg-white dark:border-white/[0.08] dark:bg-input/50'}`}
          >
            <ComposerAttachments reply={reply} onClearReply={onClearReply} textRef={textRef} files={files} onRemove={remove} />
            <ComposerBody
              isOpen={isOpen}
              textarea={textarea}
              dictation={dictation}
              attach={attachClick}
              properties={metaOutside ? null : properties}
              model={discussion || metaOutside ? null : modelControls}
              secondary={routing.secondary ? secondary : undefined}
              onStop={onStop}
              primary={primary}
              busy={routing.busy}
              canQueue={routing.canQueue}
              pending={pending}
              canSend={canSend}
              locked={locked}
              send={send}
            />
          </InputGroup>
        </QueueFrame>
        <ComposerMeta
          isNewSession={isNewSession}
          isOpen={isOpen}
          discussion={discussion}
          properties={properties}
          modelControls={modelControls}
          repo={repo}
          local={local}
          locationKind={locationKind}
          build={build}
          machine={machine}
          showRepo={showRepo}
        />
        <DictationNotice dictation={dictation} className="px-3.5 pt-2" />
        <DictationConnect dictation={dictation} />
      </form>
    </div>
  )
}

function composerFrameClass(p: { flush?: boolean; tight?: boolean; bare?: boolean; isOpen: boolean }) {
  const pad = p.tight ? 'px-2.5 pb-2.5' : p.bare ? 'pr-5 pb-3 pl-[calc(20px+var(--thread-rail))]' : p.isOpen ? 'px-5 pb-5' : 'px-5 pb-3'
  return `@container/composer flex w-full shrink-0 flex-col gap-4 ${p.flush ? '' : `mx-auto max-w-(--chat-width) ${pad}`} [--control-radius:18px]`
}

function ComposerAttachments({
  reply,
  onClearReply,
  textRef,
  files,
  onRemove,
}: {
  reply?: Reply
  onClearReply?: () => void
  textRef: RefObject<HTMLTextAreaElement | null>
  files: Pending[]
  onRemove: (key: string) => void
}) {
  return (
    <>
      {reply && (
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
      {files.length > 0 && (
        <InputGroupAddon align="block-start" className="flex-wrap justify-start gap-2 px-3 pt-3 pb-0">
          <ImageLightbox images={files.map((f) => ({ id: f.key, src: f.preview, alt: f.name }))} label="Attached images">
            {files.map((file, index) => (
              <AttachmentTile key={file.key} file={file} index={index} onRemove={() => onRemove(file.key)} />
            ))}
          </ImageLightbox>
        </InputGroupAddon>
      )}
    </>
  )
}

function ComposerBody(p: {
  isOpen: boolean
  textarea: ReactNode
  dictation: ReturnType<typeof useDictation>
  attach?: () => void
  properties?: ReactNode
  model: ReactNode
  secondary?: SecondarySend
  onStop?: () => void
  primary: string
  busy: boolean
  canQueue: boolean
  pending: boolean
  canSend: boolean
  locked: boolean
  send: (action: SendAction) => void
}) {
  if (p.isOpen) {
    return (
      <div data-testid="composer-controls" className={`flex min-h-[44px] w-full min-w-0 gap-2 px-2.5 py-2 ${p.dictation.recording ? 'items-center' : 'items-end'}`}>
        {p.dictation.recording ? (
          <DictationBar dictation={p.dictation} />
        ) : (
          <>
            <AttachButton disabled={!p.attach} onClick={() => p.attach?.()} />
            {p.textarea}
            {p.secondary && <SecondaryButton secondary={p.secondary} disabled={!p.canSend} onClick={() => p.send('secondary')} />}
            <PrimaryButton label={p.primary} busy={p.busy} canQueue={p.canQueue} pending={p.pending} canSend={p.canSend} locked={p.locked} dictation={p.dictation} onStop={p.onStop} />
          </>
        )}
      </div>
    )
  }
  return (
    <>
      {p.textarea}
      <InputGroupAddon align="block-end" className="px-2 pt-2 pb-2">
        {p.dictation.recording ? <DictationBar dictation={p.dictation} /> : <ComposerRow {...p} />}
      </InputGroupAddon>
    </>
  )
}

function ComposerMeta(p: {
  isNewSession: boolean
  isOpen: boolean
  discussion?: boolean
  properties?: ReactNode
  modelControls: ReactNode
  repo?: string
  local?: boolean
  locationKind?: DorkLocation
  build?: string | null
  machine?: MachineNow | null
  showRepo?: boolean
}) {
  if (p.isNewSession) {
    return (
      <div data-testid="composer-meta" className="mt-2.5 flex min-w-0 items-center justify-between gap-2 px-1">
        {p.properties}
        {!p.discussion && p.modelControls}
      </div>
    )
  }
  if (p.isOpen) {
    return (
      <div data-testid="composer-meta" className="mt-2 flex min-w-0 items-center justify-between gap-3 pr-2.5 pl-[18px]">
        <OpenSessionMetadata repo={p.repo} local={p.local} locationKind={p.locationKind} build={p.build} machine={p.machine} showRepo={p.showRepo} />
        {!p.discussion && p.modelControls}
      </div>
    )
  }
  return null
}

/** A new worker's repository and location, in the metadata row below the composer. */
function NewSessionProperties({ location, disabled, repository }: { location?: LocationChoice; disabled: boolean; repository: ReactNode }) {
  return (
    <div data-testid="new-session-properties" className="flex min-w-0 items-center gap-1 [--control-radius:8px]">
      {repository}
      {location && <LocationMenu choice={location} disabled={disabled} />}
    </div>
  )
}

/** An open chat's metadata under the single-row composer: repository and environment. */
function OpenSessionMetadata({
  repo,
  local,
  locationKind,
  build,
  machine,
  showRepo,
}: {
  repo?: string
  local?: boolean
  locationKind?: DorkLocation
  build?: string | null
  machine?: MachineNow | null
  showRepo?: boolean
}) {
  const loc: DorkLocation = locationKind ?? (local ? 'local' : 'cloud')
  const LocIcon = LOCATION_ICONS[loc]
  const repoShort = repo?.includes('/') ? repo.slice(repo.indexOf('/') + 1) : repo
  const bar = build !== undefined ? machineBar(build ?? 'Base machine', machine) : undefined
  return (
    <div className="flex min-w-0 items-center gap-3 text-[13px] text-muted-foreground">
      {showRepo !== false && repo && (
        <span title={repo} data-testid="chat-repository" className="flex min-w-0 items-center gap-1.5">
          <OwnerAvatar owner={ownerOf(repo)} size={16} className="size-3.5 shrink-0" />
          <span className="max-w-36 truncate">{repoShort}</span>
        </span>
      )}
      <span title={bar?.title ?? LOCATION_NAMES[loc]} data-testid={loc === 'local' ? 'chat-local' : 'chat-location'} className="flex shrink-0 items-center gap-1.5">
        <LocIcon className="size-3.5 shrink-0" />
        <span>{LOCATION_NAMES[loc]}</span>
      </span>
    </div>
  )
}

/** The field's padding and type, shared by the text and the chips drawn under it so the two line up character for character. */
const FIELD_TEXT = 'min-h-0 px-3 pt-2.5 pb-2 text-base leading-5 md:text-[15px]'
/** The new worker page's taller box sets its text further in from the rounded corner. */
const NEW_SESSION_TEXT = 'min-h-[54px] px-4 pt-3.5 pb-2 text-base leading-5 md:text-[15px]'
const SINGLE_ROW_TEXT = 'min-h-0 px-1.5 py-1 text-base leading-5 md:text-[15px]'
const fieldText = (isOpen: boolean, isNewSession: boolean) => (isOpen ? SINGLE_ROW_TEXT : isNewSession ? NEW_SESSION_TEXT : FIELD_TEXT)

/**
 * The draft as the box shows it (lib/mentionTokens): `@[title](dork:id)` as `@title`, written back with its id as it is edited, so
 * the caret never walks through an id. `ranges` are the mentions in the shown text; Backspace at a mention's end removes all of it.
 */
function useMentionText(text: string, setText: (text: string) => void, mentions?: Mentions) {
  const people = mentions?.people
  const prs = mentions?.prs
  const repos = mentions?.repos
  const { shown, targets } = useMemo(() => showMentions(text), [text])
  // The draft's own mentions first, so one keeps its id even when its chat is not offered here; then whom and what the menu offers.
  const known = useMemo(() => [...targets, ...(people ?? []), ...(prs ?? []), ...(repos ?? []).map(repoTarget)], [targets, people, prs, repos])
  const ranges = useMemo(() => mentionRanges(shown, known), [shown, known])
  // A pick from the menu is known at once, before the draft that holds it comes back (a typed PR the menu never listed).
  const setShown = useCallback((next: string, picked?: MentionTarget) => setText(storeMentions(next, picked ? [picked, ...known] : known)), [setText, known])
  const chipsRef = useRef<HTMLDivElement>(null)
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    const el = e.currentTarget
    if (e.key !== 'Backspace' || e.altKey || e.metaKey || e.ctrlKey || el.selectionStart !== el.selectionEnd) return false
    const chip = ranges.find((r) => r.end === el.selectionStart)
    if (!chip) return false
    e.preventDefault()
    const next = shown.slice(0, chip.start) + shown.slice(chip.end)
    setShown(next)
    requestAnimationFrame(() => el.value === next && el.setSelectionRange(chip.start, chip.start))
    return true
  }
  const syncScroll = (e: UIEvent<HTMLTextAreaElement>) => {
    if (chipsRef.current) chipsRef.current.scrollTop = e.currentTarget.scrollTop
  }
  return { shown, setShown, ranges, chipsRef, onKeyDown, syncScroll }
}

/** The second button for the first worker or dork the draft mentions, "Send to <name>"; none without one (a pull request or repository is no chat). */
function mentionSend(ranges: MentionRange[], sendTo?: (target: MentionTarget) => SecondarySend['onSend']): SecondarySend | undefined {
  const target = sendToTarget(ranges)
  return target && sendTo ? { label: `Send to ${target.title}`, onSend: sendTo(target) } : undefined
}

/**
 * The mentions' chips, drawn under the transparent field: a copy of the text in clear ink with each `@title` on a tinted pill, so the
 * field's own text reads as a token without the box being anything but a textarea.
 */
function MentionChips({ shown, ranges, chipsRef, textClass = FIELD_TEXT }: { shown: string; ranges: MentionRange[]; chipsRef: RefObject<HTMLDivElement | null>; textClass?: string }) {
  if (!ranges.length) return null
  const parts: ReactNode[] = []
  let at = 0
  for (const r of ranges) {
    parts.push(shown.slice(at, r.start))
    parts.push(
      <mark key={r.start} data-testid="mention-chip" className="rounded-[4px] bg-sky-500/14 text-transparent dark:bg-sky-400/20">
        {shown.slice(r.start, r.end)}
      </mark>,
    )
    at = r.end
  }
  // A trailing line break needs a character after it to take up its line, as the field's does.
  parts.push(`${shown.slice(at)}\u200b`)
  return (
    <div ref={chipsRef} aria-hidden className={`pointer-events-none absolute inset-0 overflow-hidden break-words whitespace-pre-wrap text-transparent ${textClass}`}>
      {parts}
    </div>
  )
}

/** Where Enter, ⌥ Enter, ⌘ Enter and the two send buttons go (lib/sendRouting): Enter sends now, ⌥ Enter queues while a turn runs. */
function useSendRouting(o: {
  onQueue?: (images: AttachedImage[]) => void | Promise<unknown>
  onStop?: () => void
  secondary?: SecondarySend
  isNewSession: boolean
  canSend: boolean
  submit: (handler?: (images: AttachedImage[]) => void | Promise<unknown>) => Promise<void>
}) {
  // The chat offers `onQueue` only while a turn runs; ⌥ Enter then queues, and Enter and the primary button still send now.
  const routing = { busy: !!o.onQueue || !!o.onStop, canQueue: !!o.onQueue, secondary: !!o.secondary && !o.isNewSession }
  const send = (action: SendAction | null) => {
    if (!action || !o.canSend) return
    if (action === 'queue' && o.onQueue) void o.submit(o.onQueue)
    else if (action === 'secondary' && o.secondary) void o.submit(o.secondary.onSend)
    else void o.submit()
  }
  return { routing, primary: o.isNewSession ? 'Start' : 'Send', send }
}

/** A key in the field that sends: what it does (sendAction), with the browser's own Enter kept from adding a line. */
function sendOnKey(e: KeyboardEvent<HTMLTextAreaElement>, routing: SendContext, send: (action: SendAction) => void) {
  const action = sendAction({ key: e.key, shiftKey: e.shiftKey, metaKey: e.metaKey, ctrlKey: e.ctrlKey, altKey: e.altKey, isComposing: e.nativeEvent.isComposing }, routing)
  if (!action) return
  e.preventDefault()
  send(action)
}

/**
 * The row under the text: a perfectly round `+` on the left; the borderless model picker, optional secondary send, and the
 * round primary circle (dictate when empty, icon-only send when typing, stop while working) on the right.
 */
function ComposerRow(p: {
  attach?: () => void
  properties?: ReactNode
  model: ReactNode
  secondary?: SecondarySend
  onStop?: () => void
  primary: string
  busy: boolean
  canQueue: boolean
  pending: boolean
  canSend: boolean
  locked: boolean
  dictation: ReturnType<typeof useDictation>
  send: (action: SendAction) => void
}) {
  return (
    <div data-testid="composer-controls" className="flex w-full min-w-0 items-center gap-1.5">
      <div className="flex min-w-0 flex-auto items-center gap-1.5">
        <AttachButton disabled={!p.attach} onClick={() => p.attach?.()} />
        {p.properties}
      </div>
      {p.model}
      {p.secondary && <SecondaryButton secondary={p.secondary} disabled={!p.canSend} onClick={() => p.send('secondary')} />}
      <PrimaryButton label={p.primary} busy={p.busy} canQueue={p.canQueue} pending={p.pending} canSend={p.canSend} locked={p.locked} dictation={p.dictation} onStop={p.onStop} />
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
export function useTypeToFocus(textRef: RefObject<HTMLTextAreaElement | null>, enabled: boolean) {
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

import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react'
import { PaperclipIcon } from 'lucide-react'
import { Button } from '@dorks/ui/button'
import {
  AttachmentTile,
  hasMessage,
  IMAGE_TYPES,
  ModelControls,
  modeOf,
  RepositoryControl,
  useAttachments,
  useFileDrop,
  useTypeToFocus,
  type AgentProvider,
  type AttachedImage,
  type ModelPicker,
} from './ChatComposer'
import { useComposerMenu, type Mentions } from './ComposerMenu'
import type { EnvironmentChoice } from './EnvironmentPicker'
import { ImageLightbox } from './ImageLightbox'
import { Keys } from './Keys'
import { LocationMenu, type LocationChoice } from './LocationMenu'
import type { ModeChoice } from './ModeMenu'
import type { AgentModelChoice } from '@dorks/shared'
import { PROSE_INPUT } from '@/lib/proseInput'

/** The draft is one message: its first line is the task's title, the rest its details, a blank line between them. */
export function splitTask(text: string): { title: string; body: string } {
  const at = text.indexOf('\n')
  if (at < 0) return { title: text, body: '' }
  return { title: text.slice(0, at), body: text.slice(at + 1).replace(/^\n/, '') }
}
/** The worker's title when the task has details: its first line alone, so the details never run into it. */
export function taskTitle(text: string): string | undefined {
  const { title, body } = splitTask(text)
  return body.trim() ? title.trim() || undefined : undefined
}
export const joinTask = (title: string, body: string) => (body ? `${title}\n\n${body}` : title)

/**
 * Every property trigger in the row as a pill (Linear's issue properties): the composer's own menus (where it runs, its build and
 * repository, the model and effort) drawn with a hairline, a full radius and the value in the foreground.
 */
const PILLS =
  'flex flex-wrap items-center gap-1.5 text-[13px] [&_button]:h-7 [&_button]:rounded-full [&_button]:border [&_button]:border-border [&_button]:px-2.5 [&_button]:text-foreground [&_button]:hover:bg-accent'

/** A ⌘ Enter anywhere in the form starts the session; Enter in the title moves on to the details. */
function onTitleKey(e: KeyboardEvent<HTMLTextAreaElement>, body: HTMLTextAreaElement | null, submit: () => void) {
  if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
  e.preventDefault()
  if (e.metaKey || e.ctrlKey) submit()
  else body?.focus()
}

/**
 * New session as a page, the way a Linear issue is written: a ball for whose session it is (`icon`), a borderless title-sized line for
 * the task and its details below, growing as they are written, with no box around them; then the session's properties as pills (the
 * dork it starts in, where it runs, its build and repository, the model with its effort, attachments) and Start, with ⌘ Enter.
 * Attaching (the pill, a paste or a drop anywhere in the window) and the details' `/` and `@` menus are the message box's.
 */
export function NewSessionForm({
  icon,
  dorkPill,
  text,
  setText,
  onSubmit,
  pending,
  disabled,
  environment,
  location,
  mode,
  provider,
  setProvider,
  codexEnabled,
  codexHidden,
  antigravityEnabled,
  devinEnabled,
  picker,
  catalog,
  upload,
  draftKey,
  mentions,
  focusKey,
}: {
  icon: ReactNode
  dorkPill?: ReactNode
  text: string
  setText: (text: string) => void
  onSubmit: (images: AttachedImage[]) => void | Promise<unknown>
  pending: boolean
  disabled?: boolean
  environment: EnvironmentChoice
  location?: LocationChoice
  mode: ModeChoice
  provider: AgentProvider
  setProvider: (provider: AgentProvider, choice?: { model?: string; effort?: string }) => void
  codexEnabled?: boolean
  codexHidden?: boolean
  antigravityEnabled?: boolean
  devinEnabled?: boolean
  picker?: ModelPicker
  catalog?: Partial<Record<AgentProvider, AgentModelChoice[]>>
  upload?: (file: File) => Promise<string>
  draftKey?: string
  mentions?: Mentions
  focusKey?: string
}) {
  const formRef = useRef<HTMLFormElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const titleRef = useRef<HTMLTextAreaElement>(null)
  const bodyRef = useRef<HTMLTextAreaElement>(null)
  const { title, body } = splitTask(text)
  const setBody = (next: string) => setText(joinTask(title, next))
  const menu = useComposerMenu({ text: body, setText: setBody, textRef: bodyRef, mentions })
  const { files, attach, remove, clearSent, ready, uploading } = useAttachments(upload, draftKey)
  const locked = pending || !!disabled
  const canAttach = !!upload && !locked
  const dragging = useFileDrop(attach, canAttach, formRef)
  const attached = ready.map((f) => ({ id: f.imageId!, name: f.name }))
  const { hasEnvironment } = modeOf(mode, undefined, environment)
  const canSend = hasMessage(text, attached.length) && !uploading && !locked && hasEnvironment
  useEffect(() => {
    if (focusKey !== undefined && !disabled && matchMedia('(hover: hover)').matches) titleRef.current?.focus()
  }, [focusKey, disabled])
  useTypeToFocus(titleRef, !disabled)
  const submit = async () => {
    if (!canSend) return
    const sent = files
    try {
      if ((await onSubmit(attached)) === false) return
    } catch {
      return
    }
    clearSent(sent, false)
  }
  return (
    <form
      ref={formRef}
      data-dragging={dragging}
      data-testid="new-session-form"
      autoComplete="off"
      className="mx-auto flex w-full max-w-[720px] flex-col px-6 pt-[12vh] pb-10 data-[dragging=true]:opacity-80"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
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
          attach(Array.from(e.target.files ?? []))
          e.target.value = ''
        }}
      />
      <div className="mb-6 flex">{icon}</div>
      <textarea
        ref={titleRef}
        aria-label="Task"
        name="title"
        rows={1}
        {...PROSE_INPUT}
        placeholder="Describe the task…"
        value={title}
        disabled={disabled}
        readOnly={pending}
        onChange={(e) => setText(joinTask(e.target.value.replace(/\n/g, ' '), body))}
        onKeyDown={(e) => onTitleKey(e, bodyRef.current, () => void submit())}
        className="field-sizing-content w-full resize-none bg-transparent text-2xl leading-8 font-medium tracking-tight outline-none placeholder:text-muted-foreground/70"
      />
      {menu.menu}
      <textarea
        ref={bodyRef}
        aria-label="Details"
        name="prompt"
        rows={3}
        {...PROSE_INPUT}
        placeholder="Add details, steps or links…"
        value={body}
        disabled={disabled}
        readOnly={pending}
        {...menu.inputProps}
        onChange={(e) => {
          setBody(e.target.value)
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
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault()
            void submit()
          }
        }}
        className="field-sizing-content mt-2 max-h-[50vh] min-h-24 w-full resize-none bg-transparent text-[15px] leading-6 outline-none placeholder:text-muted-foreground"
      />
      {files.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-2">
          <ImageLightbox images={files.map((f) => ({ id: f.key, src: f.preview, alt: f.name }))} label="Attached images">
            {files.map((file, index) => (
              <AttachmentTile key={file.key} file={file} index={index} onRemove={() => remove(file.key)} />
            ))}
          </ImageLightbox>
        </div>
      )}
      <div className={`mt-6 ${PILLS}`} data-testid="new-session-properties">
        {dorkPill}
        {location && <LocationMenu choice={location} disabled={locked} />}
        <RepositoryControl environment={environment} disabled={locked} needsRepo={mode.value === 'code'} />
        <ModelControls
          provider={provider}
          setProvider={setProvider}
          codexEnabled={codexEnabled}
          codexHidden={codexHidden}
          antigravityEnabled={antigravityEnabled}
          devinEnabled={devinEnabled}
          picker={picker}
          isNewSession
          catalog={catalog}
          disabled={pending}
        />
        <button type="button" disabled={!canAttach} onClick={() => fileRef.current?.click()} className="flex items-center gap-1.5 disabled:opacity-50">
          <PaperclipIcon className="size-3.5" />
          {files.length ? `${files.length} attached` : 'Attach'}
        </button>
      </div>
      <div className="mt-8 flex items-center gap-3 border-t border-border pt-4">
        <span className="mr-auto" />
        <Keys keys={['mod', 'Enter']} className="text-muted-foreground" />
        <Button type="submit" disabled={!canSend}>
          {pending ? 'Starting…' : 'Start'}
        </Button>
      </div>
    </form>
  )
}

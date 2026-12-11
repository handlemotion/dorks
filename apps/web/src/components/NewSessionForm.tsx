import { useEffect, useRef, type ReactNode } from 'react'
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

/** The worker's title when the task runs past one line: its first line alone, so the rest never runs into it. */
export function taskTitle(text: string): string | undefined {
  const at = text.indexOf('\n')
  if (at < 0 || !text.slice(at + 1).trim()) return undefined
  return text.slice(0, at).trim() || undefined
}

/**
 * Every property trigger in the row as a pill (Linear's issue properties): the composer's own menus (where it runs, its build and
 * repository, the model and effort) drawn with a hairline, a full radius and the value in the foreground.
 */
const PILLS =
  'flex flex-wrap items-center gap-1.5 text-[13px] [&_button]:h-7 [&_button]:rounded-full [&_button]:border [&_button]:border-border [&_button]:px-2.5 [&_button]:text-foreground [&_button]:hover:bg-accent'

/**
 * New session as a page, the way a Linear issue is written: a ball for whose session it is (`icon`), then one borderless,
 * title-sized field for the whole task that grows as it is written, then the session's properties as pills (the dork it starts in,
 * where it runs, its build and repository, the model with its effort) with a paperclip apart from them. Start floats at the page's top
 * right with its ⌘ Enter in it. Attaching (the paperclip, a paste or a drop anywhere in the window) and the `/` and `@` menus are the
 * message box's.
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
  const promptRef = useRef<HTMLTextAreaElement>(null)
  const menu = useComposerMenu({ text, setText, textRef: promptRef, mentions })
  const { files, attach, remove, clearSent, ready, uploading } = useAttachments(upload, draftKey)
  const locked = pending || !!disabled
  const canAttach = !!upload && !locked
  const dragging = useFileDrop(attach, canAttach, formRef)
  const attached = ready.map((f) => ({ id: f.imageId!, name: f.name }))
  const { hasEnvironment } = modeOf(mode, undefined, environment)
  const canSend = hasMessage(text, attached.length) && !uploading && !locked && hasEnvironment
  useEffect(() => {
    if (focusKey !== undefined && !disabled && matchMedia('(hover: hover)').matches) promptRef.current?.focus()
  }, [focusKey, disabled])
  useTypeToFocus(promptRef, !disabled)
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
      {/* Start floats at the page's top right (the page is the positioned box), over the strip that drags the desktop window. */}
      <Button type="submit" disabled={!canSend} className="absolute top-2 right-3 z-20 gap-2">
        {pending ? 'Starting…' : 'Start'}
        <Keys keys={['mod', '↵']} className="[&_kbd]:bg-primary-foreground/15 [&_kbd]:text-primary-foreground/80" />
      </Button>
      <div className="mb-5 flex">{icon}</div>
      <div className={`mb-5 ${PILLS}`} data-testid="new-session-properties">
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
      </div>
      {menu.menu}
      <textarea
        ref={promptRef}
        aria-label="Task"
        name="prompt"
        rows={1}
        {...PROSE_INPUT}
        placeholder="Describe the task…"
        value={text}
        disabled={disabled}
        readOnly={pending}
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
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
            e.preventDefault()
            void submit()
          }
        }}
        className="field-sizing-content min-h-24 w-full resize-none bg-transparent text-2xl leading-8 font-medium tracking-tight outline-none placeholder:text-muted-foreground/70"
      />
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Attach images"
          title="Attach images (or paste or drop them)"
          disabled={!canAttach}
          onClick={() => fileRef.current?.click()}
          className="-ml-1.5 shrink-0 text-muted-foreground hover:text-foreground"
        >
          <PaperclipIcon />
        </Button>
        {files.length > 0 && (
          <ImageLightbox images={files.map((f) => ({ id: f.key, src: f.preview, alt: f.name }))} label="Attached images">
            {files.map((file, index) => (
              <AttachmentTile key={file.key} file={file} index={index} onRemove={() => remove(file.key)} />
            ))}
          </ImageLightbox>
        )}
      </div>
    </form>
  )
}

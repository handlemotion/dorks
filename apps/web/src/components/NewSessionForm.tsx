import { useEffect, useRef, type ReactNode } from 'react'
import { MicIcon, PaperclipIcon } from 'lucide-react'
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
import { DictationBar, DictationConnect, DictationNotice } from './Dictation'
import { KeyHints, Keys } from './Keys'
import { Tip } from './Tip'
import { LocationMenu, type LocationChoice } from './LocationMenu'
import { InputGroupButton } from '@dorks/ui/input-group'
import type { ModeChoice } from './ModeMenu'
import type { AgentModelChoice } from '@dorks/shared'
import { PROSE_INPUT } from '@/lib/proseInput'
import { DICTATE_KEYS, useDictation } from '../lib/dictation/useDictation'

/** The worker's title when the task runs past one line: its first line alone, so the rest never runs into it. */
export function taskTitle(text: string): string | undefined {
  const at = text.indexOf('\n')
  if (at < 0 || !text.slice(at + 1).trim()) return undefined
  return text.slice(0, at).trim() || undefined
}

/**
 * Every property trigger in the row as a pill (Linear's issue properties): the composer's own menus (where it runs, its build and
 * repository, the model and effort, and Attach) drawn with a hairline, the controls' 6px radius and the value in the foreground. Attach is the
 * same button as the menus (InputGroupButton), so the row is one shape.
 */
const PILLS =
  'flex flex-wrap items-center gap-1.5 text-[13px] [&_button]:h-7 [&_button]:rounded-(--control-radius) [&_button]:border [&_button]:border-border [&_button]:px-2.5 [&_button]:text-foreground [&_button]:hover:bg-accent'

/**
 * New session as a page, the way a Linear issue is written: a ball for whose session it is (`icon`), then one borderless,
 * title-sized field for the whole task that grows as it is written, then the session's properties as pills under it (the dork it
 * starts in, where it runs, its build and repository, the model with its effort, and Attach last). Start floats at the page's top
 * right with its ⌘ Enter in it. Attaching (the pill, a paste or a drop anywhere in the window) and the `/` and `@` menus are the
 * message box's. The Dictate pill says the task into the field (docs/dictation.md): while it records, the pills give their row to
 * Cancel, the live waveform and Accept.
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
  const dictation = useDictation({ text, setText, textRef: promptRef, disabled: locked, main: true })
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
        <Keys keys={['mod', 'Enter']} className="[&_kbd]:bg-primary-foreground/15 [&_kbd]:text-primary-foreground/80 dark:[&_kbd]:bg-primary-foreground/15" />
      </Button>
      <div className="mb-5 flex">{icon}</div>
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
        readOnly={pending || dictation.recording}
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
        className="field-sizing-content w-full resize-none pb-9 bg-transparent text-2xl leading-8 font-medium tracking-tight outline-none placeholder:text-muted-foreground/70"
      />
      {/* The gap above the pills is the prompt's own bottom padding: the same at every length, and a click in it lands in the prompt. */}
      {dictation.recording && <DictationBar dictation={dictation} />}
      <div className={PILLS} data-testid="new-session-properties" hidden={dictation.recording}>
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
        <InputGroupButton
          size="sm"
          variant="ghost"
          disabled={!canAttach}
          title="Attach images (or paste or drop them)"
          onClick={() => fileRef.current?.click()}
          className="h-7 gap-1.5 px-2 text-[13px] text-muted-foreground hover:text-foreground"
        >
          <PaperclipIcon className="size-3.5" />
          {files.length ? `${files.length} attached` : 'Attach'}
        </InputGroupButton>
        {dictation.offered && (
          <Tip label={<KeyHints hints={[['Dictate', DICTATE_KEYS]]} />}>
            <InputGroupButton
              size="sm"
              variant="ghost"
              data-dictation-trigger
              disabled={locked}
              onClick={dictation.start}
              className="h-7 gap-1.5 px-2 text-[13px] text-muted-foreground hover:text-foreground"
            >
              <MicIcon className="size-3.5" />
              Dictate
            </InputGroupButton>
          </Tip>
        )}
      </div>
      <DictationNotice dictation={dictation} className="mt-3" />
      <DictationConnect dictation={dictation} />
      {files.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <ImageLightbox images={files.map((f) => ({ id: f.key, src: f.preview, alt: f.name }))} label="Attached images">
            {files.map((file, index) => (
              <AttachmentTile key={file.key} file={file} index={index} onRemove={() => remove(file.key)} />
            ))}
          </ImageLightbox>
        </div>
      )}
    </form>
  )
}

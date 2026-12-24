import { useRef, type ReactNode } from 'react'
import type { AgentModelChoice } from '@dorks/shared'
import { Composer, type AgentProvider, type AttachedImage, type ModelPicker } from './ChatComposer'
import type { Mentions } from './ComposerMenu'
import type { EnvironmentChoice } from './EnvironmentPicker'
import type { LocationChoice } from './LocationMenu'
import type { ModeChoice } from './ModeMenu'

/** The worker's title when the task runs past one line: its first line alone, so the rest never runs into it. */
export function taskTitle(text: string): string | undefined {
  const at = text.indexOf('\n')
  if (at < 0 || !text.slice(at + 1).trim()) return undefined
  return text.slice(0, at).trim() || undefined
}

/**
 * New worker page: a calm text-only prompt heading centred over the composer box, with the project, location and model controls
 * in a metadata row underneath.
 */
export function NewSessionForm({
  heading = 'What should we work on?',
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
  notice,
}: {
  heading?: string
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
  /** Between the heading and the composer: what is left to set up. */
  notice?: ReactNode
  /** Kept for callers; suggestions are no longer shown. */
  suggest?: boolean
}) {
  const formRef = useRef<HTMLDivElement>(null)
  return (
    <div ref={formRef} data-testid="new-session-form" className="my-auto flex w-full -translate-y-8 flex-col py-8">
      <h1 className="mb-6 text-center text-[24px] leading-8 font-normal! tracking-[-0.02em] text-foreground">{heading}</h1>
      {notice}
      <Composer
        flush
        typeToFocus
        text={text}
        setText={setText}
        onSubmit={onSubmit}
        pending={pending}
        disabled={disabled}
        environment={environment}
        location={location}
        mode={mode}
        provider={provider}
        setProvider={setProvider}
        codexEnabled={codexEnabled}
        codexHidden={codexHidden}
        antigravityEnabled={antigravityEnabled}
        devinEnabled={devinEnabled}
        picker={picker}
        catalog={catalog}
        upload={upload}
        draftKey={draftKey}
        mentions={mentions}
        focusKey={focusKey}
      />
    </div>
  )
}

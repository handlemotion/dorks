import { DorkLoader } from '@dorks/ui/dork-loader'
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
 * New worker page: the dorks spinner and a calm prompt heading on top, then the standard composer box (with attach, model,
 * dictation and Start inside it), and the worker's metadata properties (location, build/repository) right underneath.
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
}) {
  return (
    <div data-testid="new-session-form" className="flex w-full flex-col">
      <div className="mb-7 flex flex-col items-center gap-4 text-center">
        <DorkLoader size={88} label="New worker" className="animate-none! [&_.dork-loader-upright]:motion-reduce:animate-none!" />
        <h1 className="text-[22px] leading-7 font-normal! tracking-[-0.02em] text-foreground">{heading}</h1>
      </div>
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

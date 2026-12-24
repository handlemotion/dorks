import { useRef, type ReactNode } from 'react'
import { BugIcon, GitPullRequestIcon, MapIcon, type AppIcon } from '@dorks/ui/icons'
import { Button } from '@dorks/ui/button'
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
 * Tasks that fit any repository. Picking one writes its prompt into the composer, to edit or send.
 */
const SUGGESTIONS: { icon: AppIcon; label: string; prompt: string }[] = [
  {
    icon: BugIcon,
    label: 'Find and fix a bug',
    prompt: 'Find a bug in this repository, fix it and add a test that covers it.',
  },
  {
    icon: GitPullRequestIcon,
    label: 'Get my open pull requests ready to merge',
    prompt: 'Go through my open pull requests: fix failing checks, resolve conflicts and answer review comments.',
  },
  {
    icon: MapIcon,
    label: 'Explain how this codebase works',
    prompt: 'Explain how this codebase is organized, how the main parts fit together and where to start reading.',
  },
]

/**
 * New worker page: a calm text-only prompt heading centred over the composer box, with the project, location and model controls
 * in a metadata row underneath, and optional suggestions below.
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
  suggest = true,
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
  /** Offer the suggestions; off while the setup checklist has their place. */
  suggest?: boolean
}) {
  const formRef = useRef<HTMLDivElement>(null)
  const pick = (prompt: string) => {
    setText(prompt)
    formRef.current?.querySelector('textarea')?.focus()
  }
  return (
    <div ref={formRef} data-testid="new-session-form" className="my-auto flex w-full flex-col py-8">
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
      {suggest && (
        // Hidden, not removed, once there is a draft: the centred layout keeps its place.
        <div role="group" aria-label="Suggestions" className={`mt-5 flex flex-col items-start ${text || disabled ? 'invisible' : ''}`}>
          {SUGGESTIONS.map(({ icon: Icon, label, prompt }) => (
            <Button key={label} type="button" variant="ghost" className="max-w-full gap-2.5 px-3 font-normal text-muted-foreground" onClick={() => pick(prompt)}>
              <Icon />
              <span className="truncate">{label}</span>
            </Button>
          ))}
        </div>
      )}
    </div>
  )
}

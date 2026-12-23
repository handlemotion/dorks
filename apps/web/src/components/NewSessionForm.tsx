import { useRef, type ReactNode } from 'react'
import { BugIcon, GitPullRequestIcon, MapIcon, type LucideIcon } from 'lucide-react'
import { Button } from '@dorks/ui/button'
import { DorksLogo } from '@dorks/ui/dork-face'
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
 * Tasks that fit any repository. Picking one writes its prompt into the composer, to edit or send. `fill` makes the Lucide icon solid:
 * its closed shapes take the text colour, and the map's folds the page's, so they read as cut out.
 */
const SUGGESTIONS: { icon: LucideIcon; fill: string; label: string; prompt: string }[] = [
  {
    icon: BugIcon,
    fill: '[&>path:nth-child(2)]:fill-current [&>path:last-child]:fill-current',
    label: 'Find and fix a bug',
    prompt: 'Find a bug in this repository, fix it and add a test that covers it.',
  },
  {
    icon: GitPullRequestIcon,
    fill: '[&>circle]:fill-current',
    label: 'Get my open pull requests ready to merge',
    prompt: 'Go through my open pull requests: fix failing checks, resolve conflicts and answer review comments.',
  },
  {
    icon: MapIcon,
    fill: '[&>path:first-child]:fill-current [&>path:not(:first-child)]:stroke-background',
    label: 'Explain how this codebase works',
    prompt: 'Explain how this codebase is organized, how the main parts fit together and where to start reading.',
  },
]

/**
 * New worker page: one dork face and a calm prompt heading centred in the space above, then the suggestions and the composer box at
 * the bottom, where a chat has it, holding attach, the worker's location and build/repository, the model, dictation and Start.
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
    <div ref={formRef} data-testid="new-session-form" className="flex w-full flex-1 flex-col">
      <div className="flex flex-1 flex-col items-center justify-center gap-4 py-8 text-center">
        <DorksLogo size={36} label="New worker" />
        <h1 className="text-[22px] leading-7 font-normal! tracking-[-0.02em] text-foreground">{heading}</h1>
      </div>
      {suggest && (
        // Hidden, not removed, once there is a draft: the heading above keeps its place.
        <div role="group" aria-label="Suggestions" className={`mb-4 flex flex-col items-start gap-1 ${text || disabled ? 'invisible' : ''}`}>
          {SUGGESTIONS.map(({ icon: Icon, fill, label, prompt }) => (
            <Button key={label} type="button" variant="ghost" size="lg" className="max-w-full gap-2.5 px-3 font-normal text-muted-foreground" onClick={() => pick(prompt)}>
              <Icon className={fill} />
              <span className="truncate">{label}</span>
            </Button>
          ))}
        </div>
      )}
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

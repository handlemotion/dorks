import { useErrorToast } from '../../../lib/errorToast'
import { CatchBoundary, createFileRoute, Link, useRouterState } from '@tanstack/react-router'
import { ImageCommentsProvider } from '../../../components/ImageComments'
import { useCallback, useEffect, useMemo, useState, useRef, useSyncExternalStore, type ComponentProps } from 'react'
import type { DesktopOptions } from '@dorks/client'
import { claudeModelChoices, primaryDork, isDorkLocation, isDorkMode, type DorkLocation, type DorkMode, type SideChatSummary, type SubscriptionView } from '@dorks/shared'
import { ChevronDownIcon, InfoIcon } from 'lucide-react'
import { MeetYourDork } from '../../../components/NewDorkDialog'
import type { Settings } from '@dorks/client'
import {
  useBuilds,
  useDork,
  useDorkEvents,
  useDorkState,
  useDorks,
  useDorksClient,
  useGithubRepos,
  usePullRequest,
  useSettings,
  useSubscriptions,
  useWorkspaceRoots,
  useWorkspaceTree,
} from '@dorks/client/react'
import { BrandCircle } from '../../../components/BrandCircle'
import { SessionSkeleton } from '../../../components/SessionSkeleton'
import { Alert, AlertDescription } from '@dorks/ui/alert'
import { usePhoneThread } from '../../../phone/context'
import { Button } from '@dorks/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@dorks/ui/dropdown-menu'
import { InputGroup, InputGroupButton } from '@dorks/ui/input-group'
import { resolveSharedImages } from '../../../components/ChatBlock'
import { CrewDetails, requestArtifact, requestWorker } from '../../../components/CrewDetails'
import { OpenArtifact } from '../../../components/ArtifactCard'
import { AGENT_NAMES, SessionChat, SideChatRefusal } from '../../../components/SessionChat'
import { ChatDetails } from '../../../components/ChatDetails'
import { requestPreview } from '../../../components/PreviewCard'
import { OpenFile, requestFile } from '../../../components/FileLink'
import { requestAgent } from '../../../components/chat-details/AgentThread'
import { StackedCard, ThreadLayout, ShowDetailsButton, useThreadDetails } from '../../../components/chat-details/layout'
import type { ChatDetailsData } from '../../../components/chat-details/types'
import type { WorkspaceSource } from '../../../components/chat-details/Files'
import type { PullRequestPanelData } from '../../../components/PullRequestPanel'
import { latestTasks, progressStore, progressTurns, type ProgressTask } from '../../../lib/progress'
import { ChatHeaderMeta } from '../../../components/ChatHeaderMeta'
import { DorkHeader } from '../../../components/DorkHeader'
import { useMarkRead } from '../../../lib/markRead'
import type { Environment } from '../../../components/EnvironmentPicker'
import { initialEnvironment, rememberEnvironment, sessionBuilds } from '../../../lib/lastEnvironment'
import { withImages, Composer, claudeStartingEffort, CODEX_PREFERRED, preferredModel, type AgentProvider, type ModelPicker } from '../../../components/ChatComposer'
import { lastModel, rememberModel, type ModelChoice as Choice } from '../../../lib/lastModel'
import { startingEffort } from '../../../lib/effort'
import { ChatTitle, useChatShortcuts } from '../../../components/ChatActions'
import { ChatMenu } from '../../../components/ChatMenu'
import { ChatPeople } from '../../../components/ChatPeople'
import { UsageMenu } from '../../../components/UsageMenu'
import { useMentions } from '../../../components/ComposerMenu'
import { PageHeader } from '../../../components/PageHeader'
import { SetupStatus } from '../../../components/SetupStatus'
import { canCreate, canCreateLocal } from '../../../lib/onboarding'
import { usePending } from '../../../lib/pending'
import { useDraft, useDraftSetter } from '../../../lib/draft'
import { THUMB_WIDTH } from '../../../lib/images'
import { isDork, screenChrome, screenKind } from '../../../lib/screenKind'
import { scopeKey, shownScope, useSidebarScope } from '../../../lib/sidebarScope'
import { useCloudPlace } from '../../../components/CloudPlace'
import { showAuthorizeGithub, useCloudGithub } from '../../../lib/githubApp'

// The selected dork lives in the `dork` search param (not local state) so the sidebar can highlight it and the URL is shareable.
export const Route = createFileRoute('/_conn/_app/dorks')({
  // The sidebar's creation links can preset the new session's environment, location or mode.
  validateSearch: (s: Record<string, unknown>): { dork?: string; repo?: string; buildId?: string | null; location?: DorkLocation; mode?: DorkMode } => ({
    ...(typeof s.dork === 'string' ? { dork: s.dork } : {}),
    ...(typeof s.repo === 'string' ? { repo: s.repo } : {}),
    ...(typeof s.buildId === 'string' || s.buildId === null ? { buildId: s.buildId } : {}),
    ...(isDorkLocation(s.location) ? { location: s.location } : {}),
    ...(isDorkMode(s.mode) ? { mode: s.mode } : {}),
  }),
  component: Dorks,
})

function Notice({ children }: { children: React.ReactNode }) {
  return (
    <Alert className="mx-auto mt-3 w-full max-w-4xl" role="status">
      <InfoIcon />
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  )
}

function SessionUnavailable({ message }: { message: string }) {
  useErrorToast(message)
  return <p className="mx-auto mt-6 text-sm text-muted-foreground">{message}</p>
}

function LoadingSession({ error }: { error?: string }) {
  const phone = usePhoneThread()
  if (phone && error)
    return (
      <p className="mt-4 px-6 text-sm text-muted-foreground" role="status">
        {error}
      </p>
    )
  return <SessionSkeleton />
}

/** A link that sets up the new session (a repository, a build, where it runs, its mode). */
const presetsSession = (search: { repo?: string; buildId?: string | null; location?: DorkLocation; mode?: DorkMode }) =>
  search.repo !== undefined || search.buildId !== undefined || search.location !== undefined || search.mode !== undefined

function Dorks() {
  // The URL is user-editable, so this is not guaranteed to be a real id: the server answers not_found, which <Thread> shows.
  const { dork: selected, repo: presetRepo, buildId: presetBuild, location: presetLocation, mode: presetMode } = Route.useSearch()
  // A fresh visit resets the presets and focuses the composer, even when the link points to the current URL.
  const visit = useRouterState({ select: (s) => s.location.state.__TSR_key ?? s.location.href })
  const navigate = Route.useNavigate()
  const setSelected = (id: string) => void navigate({ search: { dork: id } })
  const settings = useSettings()
  // First run happens here: the setup checklist under the composer (SetupStatus).
  const ready = !!settings && canCreate(settings)
  const phone = usePhoneThread()
  // A link that presets the new session (a repository, a build, where it runs, its mode) opens the full form; plain /dorks is the list's home.
  const preset = presetsSession(Route.useSearch())
  if (phone && !selected) return null

  return (
    <div className="flex h-full min-h-0 flex-col" data-onboarding={settings ? (ready ? 'complete' : 'preparing') : 'loading'}>
      {!selected && <div data-tauri-drag-region="deep" className="h-12 shrink-0" />}
      {!phone && preset && settings && ready && claudeOnlyMissing(settings) && (
        <Notice>
          Add a{' '}
          <Link to="/settings" className="font-medium underline underline-offset-4">
            Claude token
          </Link>{' '}
          to start workers with Claude Code.
        </Notice>
      )}
      {selected ? (
        <CatchBoundary getResetKey={() => selected} errorComponent={() => <SessionUnavailable message="That worker could not be opened." />}>
          <Thread key={selected} dorkId={selected} />
        </CatchBoundary>
      ) : !preset ? (
        <DorksHome />
      ) : (
        <div className="relative isolate flex min-h-0 flex-1 flex-col overflow-clip" data-testid="new-session">
          <BrandCircle className="w-[124.54%]" />
          <div className="flex min-h-0 flex-1 flex-col justify-center overflow-y-auto py-12">
            <div className="mx-auto flex w-full max-w-[790px] flex-col gap-6">
              <h2 className="sr-only">What should we work on?</h2>
              <NewDork
                key={visit}
                visit={visit}
                initialRepo={presetRepo}
                initialBuildId={presetBuild}
                initialLocation={presetLocation}
                initialMode={presetMode}
                onCreated={setSelected}
                disabled={!ready}
                localReady={!!settings && canCreateLocal(settings)}
                claudeReady={claudeCanStart(settings)}
                codexReady={!!settings?.codexAccount}
                antigravityReady={!!settings?.antigravityReady}
              />
              {settings && (
                <div className="mt-6 px-5 empty:hidden">
                  <SetupStatus settings={settings} />
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

/** A document the dork's brain wrote opens in its details; a phone, which has none beside the thread, opens it under its card. */
function artifactOpener(dorkId: string, at: { hasDetails: boolean; phone: boolean }, setDetailsOpen: (open: boolean) => void) {
  if (!at.hasDetails || at.phone) return { dorkId }
  return {
    dorkId,
    open: (id: string) => {
      requestArtifact(dorkId, id)
      setDetailsOpen(true)
    },
  }
}

/**
 * Home, /dorks with no chat open (docs/modes.md, "App"): the place of the sidebar's picked ball (lib/sidebarScope.ts), opened in place
 * of the URL so the sidebar highlights it: No dork's new worker form, else that dork's thread (the primary's until a ball is picked).
 * With no dork yet and No dork never picked, first run (MeetYourDork) names and faces the primary.
 */
function DorksHome() {
  const dorks = useDorks(false)
  const navigate = Route.useNavigate()
  const [stored] = useSidebarScope(scopeKey(useCloudPlace()?.org?.id))
  const live = (dorks ?? []).filter((d) => isDork(d) && !d.archived).map((d) => d.id)
  const target = dorks === undefined ? undefined : stored === 'none' ? 'none' : live.length ? shownScope(stored, live, primaryDork(dorks)?.id) : undefined
  useEffect(() => {
    if (target) void navigate({ search: target === 'none' ? { mode: 'code' } : { dork: target }, replace: true })
  }, [target, navigate])
  if (dorks === undefined || target) return <SessionSkeleton />
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-6 pt-6 pb-24" data-testid="dorks-home">
      <MeetYourDork />
    </div>
  )
}

/** The repositories chats used, then everything the GitHub CLI login can see (the picker's own search narrows them). */
function useNewSessionRepos(dorks: { repo: string }[] | undefined): string[] {
  const github = useGithubRepos()
  const recent = [...new Set(dorks?.map((d) => d.repo).filter(Boolean) ?? [])].sort()
  return [...new Set([...recent, ...(github?.repos ?? [])])]
}

/**
 * Whether the chosen agent can start (sending stays off until it can, like the server's `missingForSession`), and whether to say so
 * above the box: with no agent at all the setup checklist asks for the token, so only an owner who has Codex and picked Claude.
 */
/** Another agent is connected but Claude is not: the page suggests adding a Claude token. */
const claudeOnlyMissing = (s: Settings) => !s.claudeToken && !!s.codexAccount

const agentGate = (provider: AgentProvider, claudeReady: boolean, codexReady: boolean, antigravityReady: boolean, devinReady: boolean) => {
  // OpenCode signs in with shared secrets (its provider keys): a missing one shows up in the thread.
  const ready: Record<AgentProvider, boolean> = { claude: claudeReady, codex: codexReady, antigravity: antigravityReady, devin: devinReady, opencode: true, pi: true }
  const missing = !ready[provider]
  // Antigravity is never in the setup checklist on its own, so a missing sign-in is always said here.
  return { missing, notice: missing && ((provider === 'claude' && (codexReady || antigravityReady || devinReady)) || provider === 'antigravity' || provider === 'devin') }
}

/** Claude Code can start: a token, or a cloud workspace whose worker asks for one in its thread (Settings.claudeInThread). */
const claudeCanStart = (s: Settings | undefined) => !!s?.claudeToken || !!s?.claudeInThread

/** Hosted Codex is off (dorks-cloud codex.ts hostedCodexOn): the picker leaves Codex out, except for a worker on the Mac. */
const codexHidden = (local: boolean, s: Settings | undefined) => !local && s?.codexHosted === false

const sessionAgentGate = (local: boolean, ...agents: Parameters<typeof agentGate>) => (local ? { missing: false, notice: false } : agentGate(...agents))

/**
 * The new session's model menu: Claude's models (what its agent last reported), or Antigravity's (what `agy models` listed for the
 * signed-in plan, on the server). OpenCode's are known once its sandbox is up: it starts on its default and changes from the thread.
 * The model and effort it shows are exactly what the first message sends: every model starts at an effort (`startingEffort`), never
 * the agent's unnamed default.
 */
function newSessionPicker(provider: AgentProvider, settings: ReturnType<typeof useSettings>, choice: Choice, setChoice: (c: Choice) => void): ModelPicker | undefined {
  if (provider === 'claude') {
    // Before Claude has reported the account's models (a first session, a cloud org), its known current ones: a real model and its efforts.
    const choices = claudeModelChoices(settings?.claudeModels)
    const selected = choices.find((c) => c.model === choice.model)
    const model = selected?.model ?? preferredModel(choices)
    const effort = selected?.efforts.some((e) => e === choice.effort) ? choice.effort : claudeStartingEffort(choices, model)
    return {
      choices,
      model,
      effort,
      fast: selected?.fast && choice.fast,
      onChange: (model, effort, fast) => setChoice({ model, effort, fast }),
    }
  }
  // Antigravity's list may not be known yet; a model from the menu's short list is chosen all the same (agy checks it at start).
  if (provider === 'antigravity' || provider === 'devin') return plainSessionPicker(provider, settings, choice, setChoice)
  // Codex lists its models once a session has run (the plan's list is then remembered); before that the menu's short list names them.
  // With none picked, the short list's first.
  if (provider === 'codex') {
    const choices = settings?.codexModels ?? []
    const model = choice.model ?? CODEX_PREFERRED
    const listed = choices.find((c) => c.model === model)?.efforts
    const efforts: string[] = listed?.length ? [...listed] : ['low', 'medium', 'high', 'xhigh']
    return { choices, model, effort: choice.effort ?? startingEffort('codex', model, efforts), onChange: (model, effort) => setChoice({ model, effort }) }
  }
  return undefined
}

const plainSessionPicker = (provider: 'antigravity' | 'devin', settings: Settings | undefined, choice: Choice, setChoice: (c: Choice) => void): ModelPicker => ({
  choices: provider === 'antigravity' ? (settings?.antigravityModels ?? []) : [],
  model: choice.model,
  onChange: (model) => setChoice({ model }),
})

/** What the first message sends for the model: the picker's own values, so it never differs from what the menu showed. */
function startChoice(provider: AgentProvider, picker: ModelPicker | undefined): Choice {
  if (!picker) return {}
  if (provider === 'claude') return { model: picker.model, effort: picker.effort, fast: picker.fast }
  if (provider === 'codex') return picker.model ? { model: picker.model, effort: picker.effort } : {}
  if (provider === 'antigravity' || provider === 'devin') return picker.model ? { model: picker.model } : {}
  return {}
}

/** The agent a new session starts on: Claude when it is connected, else the one that is. */
const firstReady = (claude: boolean, codex: boolean, antigravity: boolean, devin: boolean): AgentProvider =>
  claude ? 'claude' : codex ? 'codex' : antigravity ? 'antigravity' : devin ? 'devin' : 'claude'

function useNewSessionModel(local: boolean, claudeReady: boolean, codexReady: boolean, antigravityReady: boolean, devinReady: boolean, devinAvailable: boolean) {
  const [selection, setSelection] = useState(lastModel)
  const [pickedModel, setPickedModel] = useState(false)
  const fallback = firstReady(claudeReady, codexReady, antigravityReady, devinReady)
  const savedProvider = selection?.provider
  const provider =
    savedProvider && (savedProvider !== 'devin' || devinAvailable) && (pickedModel || local || !agentGate(savedProvider, claudeReady, codexReady, antigravityReady, devinReady).missing)
      ? savedProvider
      : fallback
  const choice = selection?.provider === provider ? selection : {}
  const setProvider = (provider: AgentProvider, choice?: Choice) => {
    const next = { provider, ...choice }
    setPickedModel(true)
    setSelection(next)
    rememberModel(next)
  }
  return { provider, choice, setProvider }
}

/** Above the box: how to connect the agent picked, when another one is connected (with none, the setup checklist asks). */
function AgentNotice({ provider }: { provider: AgentProvider }) {
  return (
    <p className="mx-5 mb-2 text-sm text-muted-foreground" role="status">
      {provider === 'devin' ? (
        <Link to="/settings/$page" params={{ page: 'connections' }} className="font-medium underline underline-offset-4">
          Connect Devin in Settings
        </Link>
      ) : provider === 'antigravity' ? (
        <>
          <Link to="/settings/$page" params={{ page: 'connections' }} className="font-medium underline underline-offset-4">
            Sign in with Google in settings
          </Link>{' '}
          to use Antigravity.
        </>
      ) : (
        <>
          Add a{' '}
          <Link to="/settings/$page" params={{ page: 'connections' }} className="font-medium underline underline-offset-4">
            Claude token in settings
          </Link>{' '}
          to use Claude Code.
        </>
      )}
    </p>
  )
}

function NewDork({
  visit,
  initialRepo,
  initialBuildId,
  initialLocation,
  initialMode,
  onCreated,
  disabled,
  localReady,
  claudeReady,
  codexReady,
  antigravityReady,
}: {
  visit: string
  initialRepo?: string
  initialBuildId?: string | null
  /** Where the session runs, preset by a sidebar link or left to the owner's default. */
  initialLocation?: DorkLocation
  initialMode?: DorkMode
  onCreated: (id: string) => void
  /** A cloud session cannot start yet (Boat, its snapshot or GitHub is missing). */
  disabled: boolean
  /** A local session can start: this client may run one on the server's computer, and GitHub is connected. */
  localReady: boolean
  claudeReady: boolean
  codexReady: boolean
  antigravityReady: boolean
}) {
  const { actions } = useDorksClient()
  const settings = useSettings()
  const dorks = useDorks()
  const builds = useBuilds()
  // A session starts in a repository, so only built builds that hold one are offered.
  const built = sessionBuilds(builds)
  const repositories = useNewSessionRepos(dorks)
  const [picked, setPicked] = useState<Environment | undefined>(undefined)
  // A picked build that is gone (deleted, or its image removed) falls back like an unpicked one.
  const env =
    picked && (picked.buildId === null || built.some((b) => b.id === picked.buildId)) ? picked : initialEnvironment(built, repositories, initialRepo, settings?.defaultBuildId, dorks, initialBuildId)
  const { buildId, repo } = env
  const location = useNewSessionLocation(initialLocation)
  const local = location?.value === 'local'
  const [message, setMessage] = useDraft('new')
  const devinReady = !!settings?.devinReady
  const devinAvailable = !!settings?.devinAvailable
  const { provider, choice, setProvider } = useNewSessionModel(local, claudeReady, codexReady, antigravityReady, devinReady, devinAvailable)
  const { run, pending } = usePending()
  const github = useCloudGithub()
  // A local session's agent uses its CLI's own login on this computer, so none of Dorks' sign-ins gate it.
  const agent = sessionAgentGate(local, provider, claudeReady, codexReady, antigravityReady, devinReady)
  const mode = newSessionMode(initialRepo, initialMode)
  // Only a code session starts in its repository, so only its `@` menu has files to offer. Its chats are the ones on the build it
  // starts on (a chat or dork: the default build).
  const mentions = useMentions(provider, undefined, undefined, local ? undefined : mode === 'code' ? buildId : (settings?.defaultBuildId ?? null))
  const picker = newSessionPicker(provider, settings, choice, (next) => setProvider(provider, next))
  return (
    <div className="[&>div]:max-w-none">
      {agent.notice && <AgentNotice provider={provider} />}
      <Composer
        text={message}
        setText={setMessage}
        // Builds are cloud machines (docs/builds.md): a local session picks only its repository.
        environment={{ builds: local ? [] : built, repositories, value: local ? { buildId: null, repo } : env, onChange: setPicked }}
        location={location}
        mode={{ value: mode }}
        provider={provider}
        setProvider={setProvider}
        codexEnabled={codexReady}
        codexHidden={codexHidden(local, settings)}
        devinEnabled={devinAvailable}
        pending={pending}
        disabled={(local ? !localReady : disabled) || agent.missing}
        picker={picker}
        catalog={{ claude: claudeModelChoices(settings?.claudeModels), antigravity: settings?.antigravityModels, codex: settings?.codexModels }}
        upload={actions.uploadImage}
        draftKey="new"
        usage={<UsageMenu provider={provider} />}
        mentions={mentions}
        focusKey={visit}
        typeToFocus
        onSubmit={(images) =>
          run(async () => {
            const created = await actions
              .createDork({
                mode,
                // Only a code session works in a repository; the others start on the chosen build's machine with none.
                // A chat or a dork has no repository, so the repository chooser's build does not apply: it starts on the owner's default
                // build (the server's fallback when buildId is omitted, a build without repositories included).
                ...(mode === 'code' ? { repo: repo.trim(), buildId: local ? null : buildId } : {}),
                ...(local ? { location: 'local' as const } : {}),
                message: withImages(message, images),
                provider,
                ...startChoice(provider, picker),
              })
              .catch((e: unknown) => {
                // A repository session needs the member's own GitHub account: offer to authorize it right here.
                if (showAuthorizeGithub(e, github, actions)) return null
                throw e
              })
            if (!created) return
            onCreated(created.id)
            if (mode === 'code') rememberEnvironment({ buildId: local ? null : buildId, repo: repo.trim() })
            setMessage('')
          })
        }
      />
    </div>
  )
}

/**
 * The new session's Cloud / Local choice (docs/local-dorks.md), only when this client may start local sessions: the location a
 * repository group's + preset, else Cloud, until the owner picks.
 */
function useNewSessionLocation(preset?: DorkLocation) {
  const settings = useSettings()
  const [picked, setPicked] = useState<DorkLocation>()
  if (!settings?.local?.available) return undefined
  return { value: picked ?? preset ?? 'cloud', onChange: setPicked }
}

/** The new session's mode (docs/modes.md), with no menu of its own: a dork from the New dork, else a code session. */
function newSessionMode(initialRepo: string | undefined, preset: DorkMode | undefined): DorkMode {
  return !initialRepo && preset ? preset : 'code'
}

type DorkView = NonNullable<ReturnType<typeof useDork>>

/** Chat details for a session: the agent's work, its pull request, screenshots (newest first), previews and computer. */
function detailsData(
  dork: DorkView,
  work: Pick<ChatDetailsData, 'progress' | 'tasks' | 'transcript'>,
  computer: Pick<NonNullable<ChatDetailsData['computer']>, 'used' | 'fetchUrl' | 'interrupt'>,
): ChatDetailsData {
  return {
    ...work,
    pr: prOf(dork.prUrl, dork.prState),
    previews: dork.previews?.map((p) => ({ name: p.title ?? `Port ${p.port}`, url: p.url, port: p.port })),
    computer: { awake: dork.state === 'working' || dork.state === 'idle', working: dork.state === 'working', ...computer },
    local: dork.location === 'local',
  }
}

/** One of the session's pull requests, read live when its panel opens. */
function useSessionPullRequest(dorkId: string, url: string): PullRequestPanelData {
  const { actions } = useDorksClient()
  const pr = usePullRequest(dorkId, url)
  const refresh = useCallback(() => actions.refreshPullRequest(dorkId, url), [actions, dorkId, url])
  return {
    view: pr.data,
    error: pr.error?.message,
    refresh,
    merge: async (method, sha) => void (await actions.mergePullRequest(dorkId, method, sha, url)),
    markReady: () => actions.markPullRequestReady(dorkId, url),
  }
}

/** While the agent works, its checkout is read this often for the Changes tab. */
const CHANGES_POLL_MS = 4000

/**
 * The Changes tab before a pull request: the session's checkout against its fork point, uncommitted edits included, read only while
 * Chat details shows and again every few seconds while the agent works (and once more when it stops, for its last edits).
 */
function useLiveChanges(dorkId: string, enabled: boolean, working: boolean) {
  const client = useDorksClient()
  const query = client.workingChanges(dorkId)
  const subscribe = useCallback((listener: () => void) => (enabled ? query.subscribe(listener) : () => {}), [query, enabled])
  const state = useSyncExternalStore(subscribe, query.getSnapshot)
  const { actions } = client
  useEffect(() => {
    if (!enabled || !working) return
    // Not from a hidden window: coming back into view, the next tick catches up.
    const timer = setInterval(() => document.visibilityState === 'visible' && actions.refreshWorkingChanges(dorkId), CHANGES_POLL_MS)
    return () => {
      clearInterval(timer)
      actions.refreshWorkingChanges(dorkId)
    }
  }, [actions, dorkId, enabled, working])
  return enabled ? state.data?.files : undefined
}

/** The Files tab's reads and saves for this session, through the client (the server asks the sandbox's bridge). */
function useWorkspace(dorkId: string): WorkspaceSource {
  const { actions } = useDorksClient()
  return useMemo(
    () => ({
      useRoots: () => useWorkspaceRoots(dorkId),
      useTree: (root: string) => useWorkspaceTree(dorkId, root),
      read: (root: string, path: string) => actions.readWorkspaceFile(dorkId, root, path),
      write: (root: string, path: string, contents: string, sha?: string) => actions.writeWorkspaceFile(dorkId, root, path, contents, sha),
      refresh: () => actions.refreshWorkspace(dorkId),
    }),
    [actions, dorkId],
  )
}

/** A failed Codex session's ChatGPT models, to restart it on another one. */
function CodexModelForm({ dork }: { dork: DorkView }) {
  const { actions } = useDorksClient()
  const [selectedModel, setSelectedModel] = useState('')
  const modelChoice = usePending()
  const models =
    dork.codexModelChoices?.flatMap((option) =>
      option.efforts.map((effort) => ({
        key: `${option.model}:${effort}`,
        model: option.model,
        effort,
      })),
    ) ?? []
  const choice = models.find((option) => option.key === selectedModel) ?? models[0]
  if (models.length === 0) return null
  return (
    <form
      className="mx-auto mt-4 flex w-full max-w-4xl shrink-0 flex-wrap items-center gap-2 px-4 text-sm"
      onSubmit={(event) => {
        event.preventDefault()
        if (choice) void modelChoice.run(() => actions.chooseCodexModel(dork.id, choice.model, choice.effort))
      }}
    >
      <span className="w-full text-muted-foreground">Available ChatGPT models</span>
      <InputGroup className="max-w-56">
        <DropdownMenu>
          <DropdownMenuTrigger render={<InputGroupButton size="sm" variant="ghost" className="w-full justify-between" aria-label="Codex model" />}>
            <span className="truncate">{choice ? `${choice.model} · ${choice.effort}` : 'Choose model'}</span>
            <ChevronDownIcon className="shrink-0" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-56">
            <DropdownMenuGroup>
              <DropdownMenuLabel>Model and effort</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={choice?.key ?? ''} onValueChange={setSelectedModel}>
                {models.map((option) => (
                  <DropdownMenuRadioItem key={option.key} value={option.key}>
                    {option.model} · {option.effort}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </InputGroup>
      <Button type="submit" size="sm" disabled={dork.state !== 'error' || modelChoice.pending || !choice}>
        {modelChoice.pending ? 'Starting…' : 'Use this model'}
      </Button>
    </form>
  )
}

function sideChatParentOf(dork: Parameters<typeof ChatMenu>[0]['dork']) {
  if (dork.provider === 'antigravity') return undefined
  return {
    id: dork.id,
    awake: !dork.archived && (dork.state === 'idle' || dork.state === 'working'),
  }
}

function useSideChatCommand(dork: Parameters<typeof ChatMenu>[0]['dork'] | null | undefined, hasDetails: boolean, showDetails: (open: boolean) => void) {
  const { actions } = useDorksClient()
  const [result, setResult] = useState<{ parentId: string; chat: SideChatSummary }>()
  const attempt = useRef<{ parentId: string; text: string; id: string; requestId: string }>(null)
  const send = async (text: string) => {
    if (dork?.provider === 'antigravity') throw new SideChatRefusal('Antigravity has no side chats', 'Side chats need Claude or Codex; Antigravity cannot fork a conversation headless.')
    if (!dork || !hasDetails || isDork(dork))
      throw new SideChatRefusal('Side chats need Chat details', 'A side chat opens as a tab in Chat details. Widen the window or open the chat on its own page.')
    const parentId = dork.id
    const previous = attempt.current
    const request = previous?.parentId === parentId && previous.text === text ? previous : { parentId, text, id: crypto.randomUUID(), requestId: crypto.randomUUID() }
    attempt.current = request
    const chat = await actions.sendSideChat(parentId, request.id, request.requestId, text)
    attempt.current = null
    setResult({ parentId, chat })
    showDetails(true)
  }
  const clear = useCallback(() => setResult(undefined), [])
  return { send, clear, opened: result?.parentId === dork?.id ? result?.chat : undefined }
}

function Thread({ dorkId }: { dorkId: string }) {
  const client = useDorksClient()
  const { actions } = client
  const { data: dork, seeded, error: dorkError } = useDorkState(dorkId)
  const { view, loading } = useDorkEvents(dorkId)
  const images = dork?.images
  const artifacts = useMemo(
    () =>
      images
        ?.map((i, n) => ({
          id: i.id,
          imageId: i.id,
          name: i.caption ?? `Screenshot ${n + 1}`,
          type: 'Screenshot',
          src: actions.imageUrl(i.id),
          thumb: actions.imageUrl(i.id, THUMB_WIDTH),
          width: i.width,
          height: i.height,
        }))
        .reverse(),
    [images, actions],
  )
  const { phone, hasDetails, detailsOpen, setDetailsOpen } = useThreadDetails()
  const sideChatCommand = useSideChatCommand(dork, hasDetails, setDetailsOpen)
  // One draft for the composer and everything on the page that writes into it (Ask for…, picked elements).
  const setText = useDraftSetter(dorkId)
  // Each chat's Progress starts on its newest step.
  useEffect(() => progressStore.reset(), [dorkId])
  useMarkRead(dorkId, dork?.unread)
  useChatShortcuts(dork)
  // Walks of the whole transcript: once per change of it, not on every render (a keystroke in the composer, a clock tick).
  const computerUsed = useMemo(() => view.blocks.some((b) => b.kind === 'tool' && b.name.startsWith('mcp__computer__')), [view.blocks])
  const tasks = useMemo(() => latestTasks(view.blocks), [view.blocks])
  const showsWork = hasDetails && detailsOpen && !(dork && isDork(dork)) // a dork's details are its crew, not Progress
  const work = useMemo(
    // Shared screenshots resolve to their URLs here as they do in the thread, so a progress message still shows its images.
    () => {
      if (!showsWork) return undefined
      const transcript = resolveSharedImages(view.blocks, actions.imageUrl).blocks
      return { progress: progressTurns(transcript), tasks, transcript }
    },
    [showsWork, view.blocks, tasks, actions],
  )
  const changes = useLiveChanges(dorkId, showsWork, dork?.state === 'working')
  const fetchDesktopUrl = useCallback((opts: DesktopOptions) => actions.desktopUrl(dorkId, opts), [actions, dorkId])
  const interruptAgent = useCallback(() => actions.interrupt(dorkId), [actions, dorkId])
  const subscriptions = useSubscriptions(dorkId)
  const usePr = useCallback((url: string) => useSessionPullRequest(dorkId, url), [dorkId])
  const workspace = useWorkspace(dorkId)
  const openFile = useCallback((path: string) => actions.openWorkspaceFile(dorkId, path), [actions, dorkId])
  // A file the agent linked in a message opens in its own Chat details tab; narrow windows and dorks have none to open it in.
  const showFile = useCallback(
    (path: string) => {
      requestFile(path)
      setDetailsOpen(true)
    },
    [setDetailsOpen],
  )
  if (dork === undefined) return <LoadingSession error={dorkError?.message} />
  if (dork === null) return <SessionUnavailable message="That worker could not be found." />
  const crew = screenChrome(dork).details === 'crew'
  /** Something the thread opens in Chat details (and shows the panel for); nothing where there are none to open it in. */
  const inDetails = <A,>(ask: (arg: A) => void) =>
    hasDetails && !crew
      ? (arg: A) => {
          ask(arg)
          setDetailsOpen(true)
        }
      : undefined
  const previewSession = { id: dorkId, agent: AGENT_NAMES[dork.provider], provider: dork.provider }
  const threadSection = (
    <ThreadBody
      dork={dork}
      phone={phone}
      loading={loading}
      tasks={tasks}
      subscriptions={subscriptions}
      detailsOpen={detailsOpen}
      onShowDetails={() => setDetailsOpen(true)}
      onSendSideChat={sideChatCommand.send}
      onOpenSteps={inDetails((keys: string[]) => progressStore.show(keys))}
      onOpenAgent={inDetails(requestAgent)}
      onOpenPreview={inDetails(requestPreview)}
      onOpenSession={
        hasDetails && crew
          ? (id: string) => {
              requestWorker(dorkId, id)
              setDetailsOpen(true)
            }
          : undefined
      }
    />
  )
  // The phone's tab bar is its only one: it holds the chat as its first tab and has no hide button. Chat details is the whole page
  // there, so it fills the row (otherwise its width is its content's: a chat with few tabs and short messages would not span the screen).
  const phoneDetails = phone ? { thread: threadSection, className: 'flex-1 border-l-0' } : { onClose: () => setDetailsOpen(false) }
  const details =
    !hasDetails || !detailsOpen || (phone && crew) ? undefined : crew ? (
      <CrewDetails dork={dork} onClose={() => setDetailsOpen(false)} onAsk={setText} />
    ) : (
      <ChatDetails
        sessionId={dorkId}
        sideChatParent={sideChatParentOf(dork)}
        openedSideChat={sideChatCommand.opened}
        onSideChatOpened={sideChatCommand.clear}
        data={{
          ...detailsData(dork, work!, { used: computerUsed, fetchUrl: fetchDesktopUrl, interrupt: interruptAgent }),
          changes,
          subscriptions,
          transcriptLoading: loading,
          artifacts,
          artifactsLoading: seeded,
          usePullRequest: usePr,
          prefetchPullRequest: (url) => client.pullRequest(dorkId, url).prefetch(),
          workspace,
          openFile,
        }}
        {...phoneDetails}
        threadTitle={dork.title}
        onGrab={(snippet) => setText((t) => (t ? `${t}\n\n` : '') + snippet)}
        previewSession={previewSession}
        onAsk={setText}
      />
    )
  const layout = (
    <ThreadLayout phone={phone} details={details} open={detailsOpen} narrow={crew}>
      {threadSection}
    </ThreadLayout>
  )
  const openArtifact = artifactOpener(dorkId, { hasDetails, phone }, setDetailsOpen)
  return (
    <ImageCommentsProvider session={previewSession}>
      <OpenFile.Provider value={hasDetails && !crew ? showFile : undefined}>
        <OpenArtifact.Provider value={openArtifact}>
          <WorkerCard dork={dork} phone={phone}>
            {layout}
          </WorkerCard>
        </OpenArtifact.Provider>
      </OpenFile.Provider>
    </ImageCommentsProvider>
  )
}

type ThreadBodyProps = {
  dork: DorkView
  phone: boolean
  loading: boolean
  tasks: readonly ProgressTask[]
  subscriptions?: readonly SubscriptionView[]
  detailsOpen: boolean
  onShowDetails: () => void
  onSendSideChat: ComponentProps<typeof SessionChat>['onSendSideChat']
  onOpenSteps: ComponentProps<typeof SessionChat>['onOpenSteps']
  onOpenAgent: ComponentProps<typeof SessionChat>['onOpenAgent']
  onOpenPreview: ComponentProps<typeof SessionChat>['onOpenPreview']
  onOpenSession: ComponentProps<typeof SessionChat>['onOpenSession']
}

/** The thread: its header (not on the phone, whose top rail is native), the model form and the conversation. */
function ThreadBody({ dork, phone, loading, tasks, subscriptions, detailsOpen, onShowDetails, ...chat }: ThreadBodyProps) {
  return (
    <section className="relative flex min-w-0 flex-1 flex-col" aria-label="thread" data-state={dork.state} data-mode={dork.mode ?? 'code'} data-screen={screenKind(dork)}>
      {phone ? null : screenChrome(dork).header === 'pill' ? (
        // A dork's chat has a slim top bar, not a page header (docs/modes.md, "Dorks"): the dork's face, name and status centred, its details one button away.
        <DorkHeader dork={dork} actions={!detailsOpen && <ShowDetailsButton onClick={onShowDetails} />} />
      ) : (
        <ThreadHeader dork={dork} tasks={tasks} subscriptions={subscriptions} detailsOpen={detailsOpen} onShowDetails={onShowDetails} />
      )}
      <CodexModelForm dork={dork} />
      {loading ? (
        <p className="mt-4 px-6 text-sm text-muted-foreground" role="status">
          Loading messages…
        </p>
      ) : (
        // Progress lives in Chat details, which narrow windows and dorks (their details are their crew) do not show. A dork's thread is
        // its messages on the phone too; `compact` only draws a worker narrow.
        <SessionChat dork={dork} compact={phone} {...chat} />
      )}
    </section>
  )
}

function ThreadHeader({
  dork,
  tasks,
  subscriptions,
  detailsOpen,
  onShowDetails,
}: {
  dork: DorkView
  tasks: readonly ProgressTask[]
  subscriptions?: readonly SubscriptionView[]
  detailsOpen: boolean
  onShowDetails: () => void
}) {
  return (
    <PageHeader
      leading={<ChatMenu dork={dork} />}
      className={detailsOpen ? 'lg:pr-1.5' : undefined}
      parent={dork.parentId ? <ParentCrumb id={dork.parentId} /> : undefined}
      title={<ChatTitle dork={dork} />}
      actions={
        <>
          <ChatHeaderMeta dork={dork} tasks={tasks} subscriptions={subscriptions} />
          <ChatPeople chat={dork} />
          {!detailsOpen && <ShowDetailsButton onClick={onShowDetails} />}
        </>
      }
    />
  )
}

/** A worker open full width: a card on its dork's card, whose strip on the left goes back to the dork (docs/crew.md). */
function WorkerCard({ dork, phone, children }: { dork: DorkView; phone: boolean; children: React.ReactNode }) {
  return phone || !dork.parentId ? <>{children}</> : <OnDorkCard parentId={dork.parentId}>{children}</OnDorkCard>
}

function OnDorkCard({ parentId, children }: { parentId: string; children: React.ReactNode }) {
  const parent = useDork(parentId)
  return <StackedCard under={[{ id: parentId, title: parent?.title ?? 'Dork' }]}>{children}</StackedCard>
}

/** A worker open full screen: its dork, one click away in the header (docs/crew.md). */
function ParentCrumb({ id }: { id: string }) {
  const parent = useDork(id)
  return (
    <Link to="/dorks" search={{ dork: id }} className="flex min-w-0 items-center gap-1.5 hover:text-foreground" aria-label={`Back to ${parent?.title ?? 'the dork'}`}>
      {parent?.icon && <span aria-hidden>{parent.icon}</span>}
      <span className="max-w-48 truncate">{parent?.title ?? 'Dork'}</span>
    </Link>
  )
}

/** The pull request from the stored url (the number is read from it, since the backend does not keep it separately) and its state. */
function prOf(url: string | undefined, state: DorkView['prState']) {
  if (!url) return undefined
  const n = /\/pull\/(\d+)/.exec(url)?.[1]
  return { url, number: n ? Number(n) : undefined, state }
}

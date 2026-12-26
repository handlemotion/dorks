import { useErrorToast } from '../../../lib/errorToast'
import { CatchBoundary, createFileRoute, Link, useRouterState } from '@tanstack/react-router'
import { ImageCommentsProvider } from '../../../components/ImageComments'
import { useCallback, useEffect, useMemo, useState, useRef, useSyncExternalStore, type ComponentProps, type ReactNode } from 'react'
import type { DesktopOptions } from '@dorks/client'
import { claudeModelChoices, isDorkLocation, isDorkMode, type DorkLocation, type DorkMode, type SideChatSummary } from '@dorks/shared'
import type { LocationChoice } from '../../../components/LocationMenu'
import { ChevronDownIcon, InfoIcon } from '@dorks/ui/icons'
import type { Settings } from '@dorks/client'
import {
  useBuilds,
  type useDork,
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
import { NewSessionForm, taskTitle } from '../../../components/NewSessionForm'
import { PanelLoader } from '@dorks/ui/dork-loader'
import { Alert, AlertDescription } from '@dorks/ui/alert'
import { usePhoneThread } from '../../../phone/context'
import { PhoneDorks } from '../../../phone/PhoneThread'
import { Button } from '@dorks/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@dorks/ui/dropdown-menu'
import { InputGroup, InputGroupButton } from '@dorks/ui/input-group'
import { resolveSharedImages } from '../../../components/ChatBlock'
import { CrewDetails, requestWorker } from '../../../components/CrewDetails'
import { OpenArtifact } from '../../../components/ArtifactCard'
import { AGENT_NAMES, SessionChat, SideChatRefusal } from '../../../components/SessionChat'
import { ChatDetails, requestComputer, requestPullRequest } from '../../../components/ChatDetails'
import { useShownServers } from '../../../components/PreviewBrowser'
import { requestPreview } from '../../../components/PreviewCard'
import { OpenFile, requestFile } from '../../../components/FileLink'
import { requestAgent } from '../../../components/chat-details/AgentThread'
import { ThreadLayout, ShowDetailsButton, useThreadDetails } from '../../../components/chat-details/layout'
import { hasUnseenPr } from '../../../components/chat-details/useOpenTabs'
import type { ChatDetailsData } from '../../../components/chat-details/types'
import type { WorkspaceSource } from '../../../components/chat-details/Files'
import type { PullRequestPanelData } from '../../../components/PullRequestPanel'
import { latestTasks, progressStore, progressTurns, type ProgressTask } from '../../../lib/progress'
import { sentryIssueOf, type SentryIssue } from '../../../lib/sentryIssue'
import { ChatHeaderMeta } from '../../../components/ChatHeaderMeta'
import { DorkHeader } from '../../../components/DorkHeader'
import { useMarkRead } from '../../../lib/markRead'
import { useViewing } from '../../../lib/viewing'
import type { Environment } from '../../../components/EnvironmentPicker'
import { initialEnvironment, rememberEnvironment, sessionBuilds } from '../../../lib/lastEnvironment'
import { withImages, claudeStartingEffort, CODEX_PREFERRED, preferredModel, type AgentProvider, type ModelPicker } from '../../../components/ChatComposer'
import { lastModel, rememberModel, type ModelChoice as Choice } from '../../../lib/lastModel'
import { startingEffort } from '../../../lib/effort'
import { ChatTitle, useChatShortcuts } from '../../../components/ChatActions'
import { ChatMenu } from '../../../components/ChatMenu'
import { ChatPeople } from '../../../components/ChatPeople'
import { useMentions } from '../../../components/ComposerMenu'
import { PageHeader } from '../../../components/PageHeader'
import { DorkFace } from '../../../components/DorkFace'
import { SetupStatus } from '../../../components/SetupStatus'
import { canCreate, canCreateLocal } from '../../../lib/onboarding'
import { usePending } from '../../../lib/pending'
import { useDraft, useDraftSetter } from '../../../lib/draft'
import { THUMB_WIDTH } from '../../../lib/images'
import { isDork, screenChrome, screenKind } from '../../../lib/screenKind'
import { showAuthorizeGithub, useCloudGithub } from '../../../lib/githubApp'
import { useCloudPlace } from '../../../components/CloudPlace'
import type { SimulatorSource } from '../../../components/IosSimulatorView'

function simulatorSourceOf(companion?: { baseUrl: string; token: string }): SimulatorSource | undefined {
  return companion ? { kind: 'companion', baseUrl: companion.baseUrl, token: companion.token } : undefined
}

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
    <Alert className="mx-auto mt-3 w-full max-w-(--chat-width)" role="status">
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
  return <PanelLoader label="Loading worker" />
}

function Dorks() {
  // The URL is user-editable, so this is not guaranteed to be a real id: the server answers not_found, which <Thread> shows.
  const search = Route.useSearch()
  const { dork: selected } = search
  const phone = usePhoneThread()
  // The iPhone app's build (`--mode phone`) runs the lean PhoneDorks path directly so Rolldown leaves desktop-only
  // forms, headers, resizable splits and ChatDetails out of thread.html (details panels load lazily when opened).
  if (import.meta.env.MODE === 'phone' || phone) return <PhoneDorks selected={selected} />
  return <DesktopDorks search={search} />
}

function DesktopDorks({ search }: { search: ReturnType<typeof Route.useSearch> }) {
  const { dork: selected, repo: presetRepo, buildId: presetBuild, location: presetLocation, mode: presetMode } = search
  // A fresh visit resets the presets and focuses the composer, even when the link points to the current URL.
  const visit = useRouterState({ select: (s) => s.location.state.__TSR_key ?? s.location.href })
  const navigate = Route.useNavigate()
  const setSelected = (id: string) => void navigate({ search: { dork: id } })
  const settings = useSettings()
  // First run happens here: the setup checklist above the composer (SetupStatus).
  const ready = !!settings && canCreate(settings)
  const phone = false
  const { detailsOpen: newDetailsOpen, setDetailsOpen: setNewDetailsOpen, hasDetails: newHasDetails } = useThreadDetails('new', false)

  return (
    <div className="flex h-full min-h-0 flex-col" data-onboarding={settings ? (ready ? 'complete' : 'preparing') : 'loading'}>
      {!phone && settings && ready && claudeOnlyMissing(settings) && (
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
      ) : (
        <ThreadLayout
          phone={phone}
          open={newDetailsOpen}
          details={newHasDetails && newDetailsOpen ? <ChatDetails sessionId="new" data={{ progress: [], tasks: [], transcript: [] }} onClose={() => setNewDetailsOpen(false)} /> : undefined}
        >
          <section className="relative isolate flex min-h-0 min-w-0 flex-1 flex-col overflow-clip" data-testid="new-session">
            <PageHeader
              title={<span className="text-muted-foreground">New session</span>}
              className={newDetailsOpen ? 'lg:pr-1.5' : undefined}
              actions={!newDetailsOpen && <ShowDetailsButton onClick={() => setNewDetailsOpen(true)} />}
            />
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
              <div className="mx-auto flex w-full max-w-[720px] flex-1 flex-col px-5 pb-3 sm:pb-7">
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
                  setup={
                    settings && (
                      <div className="mb-4 empty:hidden">
                        <SetupStatus settings={settings} />
                      </div>
                    )
                  }
                />
              </div>
            </div>
          </section>
        </ThreadLayout>
      )}
    </div>
  )
}

/**
 * A worker card in a dork's thread opens the worker as a full chat in the main area, as its sidebar row does (docs/modes.md, "App");
 * the phone, which has no sidebar, keeps it in the dork's details.
 */
function workerOpener(dorkId: string, at: { hasDetails: boolean; phone: boolean }, setDetailsOpen: (open: boolean) => void, open: (id: string) => void) {
  if (!at.phone) return open
  if (!at.hasDetails) return undefined
  return (id: string) => {
    requestWorker(dorkId, id)
    setDetailsOpen(true)
  }
}

/**
 * Where a pull request mentioned in the thread opens: a worker's own tab in Chat details; from a dork's thread, the chat of the crew's
 * worker that has it, on its PR tab. Undefined (GitHub opens) where neither can.
 */
function prOpener(dorkId: string, crew: boolean, inDetails: ((url: string) => void) | undefined, openWorker: ((id: string) => void) | undefined) {
  if (!crew)
    return (
      inDetails &&
      ((pr: { url: string }) => {
        inDetails(pr.url)
        return true
      })
    )
  if (!openWorker) return undefined
  return (pr: { url: string; worker?: string }) => {
    if (!pr.worker || pr.worker === dorkId) return false
    requestPullRequest(pr.worker, pr.url)
    openWorker(pr.worker)
    return true
  }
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

/** An agent's models can be picked: signed in to it, or a local session (which uses its CLI's own login on this computer). */
const signedIn = (local: boolean, ready: boolean) => local || ready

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
  setup,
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
  /** The setup checklist, above the composer until every step is done. */
  setup?: ReactNode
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
  const noProject = !!env.noProject
  const location = useNewSessionLocation(initialLocation)
  const local = location?.value === 'local'
  const noBuilds = buildless(location)
  const startBuild = noBuilds ? null : buildId
  const [message, setMessage] = useDraft('new')
  const devinReady = !!settings?.devinReady
  const devinAvailable = !!settings?.devinAvailable
  const { provider, choice, setProvider } = useNewSessionModel(local, claudeReady, codexReady, antigravityReady, devinReady, devinAvailable)
  const { run, pending } = usePending()
  const github = useCloudGithub()
  const blocked = local ? !localReady : disabled
  // A local session's agent uses its CLI's own login on this computer, so none of Dorks' sign-ins gate it.
  const agent = sessionAgentGate(local, provider, claudeReady, codexReady, antigravityReady, devinReady)
  const mode = newSessionMode(initialRepo, initialMode)
  // Only a code session starts in its repository, so only its `@` menu has files to offer. Its chats are the ones on the build it
  // starts on (a chat or dork: the default build).
  const mentions = useMentions(provider, undefined, undefined, local ? undefined : mode === 'code' ? buildId : (settings?.defaultBuildId ?? null))
  const picker = newSessionPicker(provider, settings, choice, (next) => setProvider(provider, next))
  return (
    <NewSessionForm
      notice={
        <>
          {setup}
          {agent.notice && <AgentNotice provider={provider} />}
        </>
      }
      suggest={offersSuggestions(settings, noProject, blocked)}
      text={message}
      setText={setMessage}
      // Builds are cloud machines (docs/builds.md): a local session picks only its repository.
      environment={{ ...(noBuilds ? { builds: [], value: { buildId: null, repo, noProject } } : { builds: built, value: env }), repositories, onChange: setPicked }}
      location={location}
      mode={{ value: mode }}
      provider={provider}
      setProvider={setProvider}
      codexEnabled={codexReady}
      antigravityEnabled={signedIn(local, antigravityReady)}
      codexHidden={codexHidden(local, settings)}
      devinEnabled={devinAvailable}
      pending={pending}
      disabled={blocked || agent.missing}
      picker={picker}
      catalog={{ claude: claudeModelChoices(settings?.claudeModels), antigravity: settings?.antigravityModels, codex: settings?.codexModels }}
      upload={actions.uploadImage}
      draftKey="new"
      mentions={mentions}
      focusKey={visit}
      onSubmit={(images) =>
        run(async () => {
          const created = await actions
            .createDork({
              mode,
              // Only a code session works in a repository; the others start on the chosen build's machine with none.
              // A chat or a dork has no repository, so the repository chooser's build does not apply: it starts on the owner's default
              // build (the server's fallback when buildId is omitted, a build without repositories included).
              // No project: a chat with no repository, on the base machine (or this computer).
              ...(mode === 'code' && noProject ? { mode: undefined, buildId: null } : {}),
              ...(mode === 'code' && !noProject ? { repo: repo.trim(), buildId: startBuild } : {}),
              ...placement(location),
              message: withImages(message, images),
              ...(taskTitle(message) ? { title: taskTitle(message) } : {}),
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
          if (mode === 'code' && !noProject) rememberEnvironment({ buildId: startBuild, repo: repo.trim() })
          setMessage('')
        })
      }
    />
  )
}

/**
 * The suggestions are about a repository, so No project has none; until this workspace can start a worker (`blocked`), the setup
 * checklist has their place. They hold it while the settings load.
 */
const offersSuggestions = (settings: Settings | undefined, noProject: boolean, blocked: boolean) => !noProject && (!settings || !blocked)

/** A Mac worker starts from Namespace's macOS image and a local one on this computer, not from a build: both pick only a repository. */
const buildless = (location?: LocationChoice) => location?.value === 'local' || location?.value === 'mac'

/** createDork's location: none for Linux, the default. */
const placement = (location?: LocationChoice) => (location && location.value !== 'cloud' ? { location: location.value } : {})

/**
 * The new session's Linux / Mac / Local choice (docs/mac-workers.md, docs/local-dorks.md): offered by a server that runs Mac workers
 * (`Settings.mac`, the cloud) or when this client may start local sessions. The location a repository group's + preset, else Linux,
 * until the owner picks; one this workspace cannot use yet is shown with why.
 */
function useNewSessionLocation(preset?: DorkLocation): LocationChoice | undefined {
  const settings = useSettings()
  const [picked, setPicked] = useState<DorkLocation>()
  if (!settings?.local?.available && !settings?.mac) return undefined
  const unavailable: Partial<Record<DorkLocation, string>> = {
    ...(settings.mac?.available ? {} : { mac: settings.mac?.reason ?? 'Not offered by this server' }),
    ...(settings.local?.available ? {} : { local: settings.local?.reason ?? 'Open Dorks on your computer to run here' }),
  }
  const wanted = picked ?? preset ?? 'cloud'
  return { value: unavailable[wanted] ? 'cloud' : wanted, onChange: setPicked, unavailable }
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
      className="mx-auto mt-4 flex w-full max-w-(--chat-width) shrink-0 flex-wrap items-center gap-2 px-4 pb-12 text-sm"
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

/**
 * Opens Chat details for a worker chat when the agent produces something to show in it (a new pull request, a new preview server,
 * or first reaching for its computer while the chat is open), leaving brand-new chats closed until then.
 */
function useAutoOpenDetails({
  dorkId,
  dork,
  crew,
  hasDetails,
  phone,
  detailsOpen,
  loading,
  computerUsed,
  subscriptions,
  onOpen,
}: {
  dorkId: string
  dork: DorkView | null | undefined
  crew: boolean
  hasDetails: boolean
  phone: boolean
  detailsOpen: boolean
  loading: boolean
  computerUsed: boolean
  subscriptions: ReturnType<typeof useSubscriptions>
  onOpen: () => void
}) {
  const enabled = !crew && hasDetails && !phone && !detailsOpen
  useEffect(() => {
    if (!enabled || !dork) return
    const urls = [...(subscriptions?.map((s) => s.url) ?? []), ...(dork.prUrl ? [dork.prUrl] : [])]
    if (hasUnseenPr(dorkId, urls)) onOpen()
  }, [enabled, dork, dorkId, subscriptions, onOpen])

  const previewServers = useMemo(() => dork?.previews?.map((p) => ({ name: p.title ?? `Port ${p.port}`, url: p.url, port: p.port })), [dork?.previews])
  useShownServers(
    previewServers,
    (s) => {
      if (!enabled || !dork) return
      requestPreview(s.url)
      onOpen()
    },
    dorkId,
  )

  const seenComputer = useRef<{ id: string; used: boolean } | null>(null)
  useEffect(() => {
    if (loading) {
      seenComputer.current = null
      return
    }
    if (!seenComputer.current || seenComputer.current.id !== dorkId) {
      seenComputer.current = { id: dorkId, used: computerUsed }
      return
    }
    if (computerUsed && !seenComputer.current.used && enabled && dork) {
      requestComputer()
      onOpen()
    }
    seenComputer.current = { id: dorkId, used: computerUsed }
  }, [dorkId, loading, computerUsed, enabled, dork, onOpen])
}

function Thread({ dorkId }: { dorkId: string }) {
  const client = useDorksClient()
  const navigate = Route.useNavigate()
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
  const crew = Boolean(dork && screenChrome(dork).details === 'crew')
  const { phone, hasDetails, detailsOpen, setDetailsOpen } = useThreadDetails(dorkId, crew)
  const sideChatCommand = useSideChatCommand(dork, hasDetails, setDetailsOpen)
  // One draft for the composer and everything on the page that writes into it (Ask for…, picked elements).
  const setText = useDraftSetter(dorkId)
  // Each chat's Progress starts on its newest step.
  useEffect(() => progressStore.reset(), [dorkId])
  useMarkRead(dorkId, dork?.unread)
  // A dork's chat open here holds its pushes to the phone.
  useViewing(dorkId, dork, phone)
  useChatShortcuts(dork)
  // Walks of the whole transcript: once per change of it, not on every render (a keystroke in the composer, a clock tick).
  const computerUsed = useMemo(() => view.blocks.some((b) => b.kind === 'tool' && b.name.startsWith('mcp__computer__')), [view.blocks])
  const tasks = useMemo(() => latestTasks(view.blocks), [view.blocks])
  const issue = useMemo(() => sentryIssueOf(view.blocks), [view.blocks])
  const showsWork = hasDetails && detailsOpen && !crew // a dork's details are its crew, not Progress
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
  const openDetails = useCallback(() => setDetailsOpen(true), [setDetailsOpen])
  useAutoOpenDetails({ dorkId, dork, crew, hasDetails, phone, detailsOpen, loading, computerUsed, subscriptions, onOpen: openDetails })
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
  /** Something the thread opens in Chat details (and shows the panel for); nothing where there are none to open it in. */
  const inDetails = <A,>(ask: (arg: A) => void) =>
    hasDetails && !crew
      ? (arg: A) => {
          ask(arg)
          setDetailsOpen(true)
        }
      : undefined
  const openWorker = crew ? workerOpener(dorkId, { hasDetails, phone }, setDetailsOpen, (id) => void navigate({ search: { dork: id } })) : undefined
  const previewSession = { id: dorkId, agent: AGENT_NAMES[dork.provider], provider: dork.provider }
  const threadSection = (
    <ThreadBody
      dork={dork}
      phone={phone}
      loading={loading}
      tasks={tasks}
      issue={issue}
      detailsOpen={detailsOpen}
      onShowDetails={() => setDetailsOpen(true)}
      onSendSideChat={sideChatCommand.send}
      onOpenSteps={inDetails((keys: string[]) => progressStore.show(keys))}
      onOpenAgent={inDetails(requestAgent)}
      onOpenPreview={inDetails(requestPreview)}
      onOpenSession={openWorker}
      onOpenPr={prOpener(
        dorkId,
        crew,
        inDetails((url: string) => requestPullRequest(dorkId, url)),
        openWorker,
      )}
    />
  )
  // The phone's tab bar is its only one: it holds the chat as its first tab and has no hide button. Chat details is the whole page
  // there, so it fills the row (otherwise its width is its content's: a chat with few tabs and short messages would not span the screen).
  const phoneDetails = phone ? { thread: threadSection, className: 'flex-1 border-l-0' } : { onClose: () => setDetailsOpen(false) }
  const place = useCloudPlace()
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
          simulator: simulatorSourceOf(place?.companion),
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
  // A document the dork's brain wrote opens under its card in the thread: a dork's Details has no tabs to open it in.
  const openArtifact = { dorkId }
  return (
    <ImageCommentsProvider session={previewSession}>
      <OpenFile.Provider value={hasDetails && !crew ? showFile : undefined}>
        <OpenArtifact.Provider value={openArtifact}>{layout}</OpenArtifact.Provider>
      </OpenFile.Provider>
    </ImageCommentsProvider>
  )
}

type ThreadBodyProps = {
  dork: DorkView
  phone: boolean
  loading: boolean
  tasks: readonly ProgressTask[]
  issue?: SentryIssue
  detailsOpen: boolean
  onShowDetails: () => void
  onSendSideChat: ComponentProps<typeof SessionChat>['onSendSideChat']
  onOpenSteps: ComponentProps<typeof SessionChat>['onOpenSteps']
  onOpenAgent: ComponentProps<typeof SessionChat>['onOpenAgent']
  onOpenPreview: ComponentProps<typeof SessionChat>['onOpenPreview']
  onOpenSession: ComponentProps<typeof SessionChat>['onOpenSession']
  onOpenPr: ComponentProps<typeof SessionChat>['onOpenPr']
}

/** The thread: its header (not on the phone, whose top rail is native), the model form and the conversation. */
function ThreadBody({ dork, phone, loading, tasks, issue, detailsOpen, onShowDetails, ...chat }: ThreadBodyProps) {
  return (
    <section className="relative flex min-w-0 flex-1 flex-col" aria-label="thread" data-state={dork.state} data-mode={dork.mode ?? 'code'} data-screen={screenKind(dork)}>
      {phone ? null : screenChrome(dork).header === 'pill' ? (
        // A dork's chat has a slim top bar, not a page header (docs/modes.md, "Dorks"): the dork's face, name and status centred, its details one button away.
        <DorkHeader dork={dork} actions={!detailsOpen && <ShowDetailsButton onClick={onShowDetails} />} />
      ) : (
        <ThreadHeader dork={dork} tasks={tasks} issue={issue} detailsOpen={detailsOpen} onShowDetails={onShowDetails} />
      )}
      <CodexModelForm dork={dork} />
      {/* Progress lives in Chat details, which narrow windows and dorks (their details are their crew) do not show. A dork's thread is
          its messages on the phone too; `compact` only draws a worker narrow. While its messages load, the thread shows the circle of dorks
          between the header and the composer, which stay put. */}
      <SessionChat dork={dork} compact={phone} loading={loading} {...chat} />
    </section>
  )
}

function ThreadHeader({ dork, tasks, issue, detailsOpen, onShowDetails }: { dork: DorkView; tasks: readonly ProgressTask[]; issue?: SentryIssue; detailsOpen: boolean; onShowDetails: () => void }) {
  // On the desktop a chat's actions are its sidebar row's right click (ChatRowMenuItems); the phone, with no sidebar, keeps the •••.
  const phone = usePhoneThread()
  return (
    <PageHeader
      leading={phone ? <ChatMenu dork={dork} /> : undefined}
      className={detailsOpen ? 'lg:pr-1.5' : undefined}
      title={<ChatTitle dork={dork} />}
      actions={
        <>
          <ChatHeaderMeta dork={dork} tasks={tasks} issue={issue} />
          <ChatPeople chat={dork} />
          {!detailsOpen && <ShowDetailsButton onClick={onShowDetails} />}
        </>
      }
    />
  )
}

/** The pull request from the stored url (the number is read from it, since the backend does not keep it separately) and its state. */
function prOf(url: string | undefined, state: DorkView['prState']) {
  if (!url) return undefined
  const n = /\/pull\/(\d+)/.exec(url)?.[1]
  return { url, number: n ? Number(n) : undefined, state }
}

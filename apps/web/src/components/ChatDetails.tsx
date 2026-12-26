import type { SideChatSummary, VerificationRun } from '@dorks/shared'
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import {
  ActivityIcon,
  MessageSquareIcon,
  BotIcon,
  FileIcon,
  FolderTreeIcon,
  GitPullRequestIcon,
  LayersIcon,
  MonitorIcon,
  IconSidebarHiddenRightWide,
  PlusIcon,
  SearchIcon,
  SmartphoneIcon,
  XIcon,
} from '@dorks/ui/icons'
import { Button } from '@dorks/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@dorks/ui/tabs'
import { ComputerView } from './ComputerView'
import { IosSimulatorView, useBootedSimulators } from './IosSimulatorView'
import { BAR_BUTTON, PreviewBrowser, useShownServers, type PreviewSession } from './PreviewBrowser'
import { Tip } from './Tip'
import { EmptyState } from './EmptyState'
import { HERE } from './LocationMenu'
import { ProgressPanel } from './ProgressPanel'
import { useProgress } from '../lib/progress'
import { usePreviewRequest } from './PreviewCard'
import { PullRequestPanel, TAB_CLASS, type PrStackEntry, type PullRequestPanelData } from './PullRequestPanel'
import { PrIcon, type PrStatusState } from './PrStatus'
import { Artifacts } from './chat-details/Artifacts'
import { FileView } from './chat-details/FileView'
import { useFileRequest } from './FileLink'
import { PanelScroll } from './TopFade'
import { AgentThread, agentTitle, useAgentRequest } from './chat-details/AgentThread'
import { SideChat, useSideChats, type SideChatParent } from './chat-details/SideChat'
import { NewTab } from './chat-details/NewTab'
import { sessionPrs, stackOf, stackRoot } from './chat-details/prStack'
import { PANEL_LABEL, PANELS, type ChatDetailsData, type Panel, type TabKey } from './chat-details/types'
import { useOpenTabs } from './chat-details/useOpenTabs'
import { usePhoneThread } from '../phone/context'
import { usePhoneNewTab } from '../phone/newTab'
import { usePhoneSelectPanel } from '../phone/panel'
import { postToHost } from '../phone/transport'
import { PanelLoader } from '@dorks/ui/dork-loader'

const PANEL_ICON: Record<Panel, ReactNode> = {
  progress: <ActivityIcon />,
  artifacts: <LayersIcon />,
  changes: <GitPullRequestIcon />,
  files: <FolderTreeIcon />,
  computer: <MonitorIcon />,
  simulator: <SmartphoneIcon />,
}
/** The Files tab (Pierre's tree and editor) loads when it is first opened. */
const Files = lazy(() => import('./chat-details/Files'))

/**
 * Chat details: the right side of a chat, full height and flush to the window's edge, split from the chat by one full-height hairline
 * (the resize handle sits on it). Its top bar is 40px, placed so its labels share the chat title's centre line (24px from the top),
 * and holds the open tabs like a browser: Progress, Artifacts, Changes, Computer and one per pull request, in any order, each closable
 * (its icon turns into an X on hover, nothing moves), then "+" for a New tab, an index of the session's pull requests, artifacts and
 * panels. The open tabs and the selected one are remembered per session. The hide button keeps ShowDetailsButton's spot.
 */
/**
 * The last Progress reveal a panel acted on, kept outside the component so a remount (hide and show, another session) does not
 * replay an old reveal over the restored tabs, while a card that opens the panel still brings Progress up.
 */
let handledReveal = 0
/** The same for the thread's asks to open a preview (a preview card's open button). */
let handledPreview = 0
/** The same for a file the agent linked in a message. */
let handledFile = 0
/** The same for a subagent line asking for its chat. */
let handledAgent = 0
/** The same for the agent reaching for its computer while the panel was hidden. */
let handledComputer = 0
/** The same for opening the iPhone simulator panel. */
let handledSimulator = 0

let askedSimulatorVersion = 0
let askedSimulatorUdid: string | undefined
const askedSimulatorListeners = new Set<() => void>()
export function requestSimulator(udid?: string) {
  askedSimulatorUdid = udid
  askedSimulatorVersion++
  for (const l of askedSimulatorListeners) l()
}
const subscribeAskedSimulator = (l: () => void) => {
  askedSimulatorListeners.add(l)
  return () => void askedSimulatorListeners.delete(l)
}
const readAskedSimulator = () => askedSimulatorVersion

let askedComputerVersion = 0
const askedComputerListeners = new Set<() => void>()
export function requestComputer() {
  askedComputerVersion++
  for (const l of askedComputerListeners) l()
}
const subscribeAskedComputer = (l: () => void) => {
  askedComputerListeners.add(l)
  return () => void askedComputerListeners.delete(l)
}
const readAskedComputer = () => askedComputerVersion

/**
 * A pull request to bring up when this session's Chat details next show, by session: a dork's Details opens a worker's PR in that
 * worker's own chat (CrewDetails), which mounts after the navigation.
 */
const askedPr = new Map<string, string>()
const askedPrListeners = new Set<() => void>()
let askedPrVersion = 0
/** Also while the panel shows: a pull request mentioned in the thread opens its tab at once. */
export function requestPullRequest(sessionId: string, url: string) {
  askedPr.set(sessionId, url)
  askedPrVersion++
  for (const l of askedPrListeners) l()
}
const subscribeAskedPr = (l: () => void) => {
  askedPrListeners.add(l)
  return () => void askedPrListeners.delete(l)
}
const readAskedPr = () => askedPrVersion

const detailsPanelAttr = (onThread: boolean) => (onThread ? undefined : '')

/** On desktop, brings up a newly opened PR's tab automatically; on phone, never hijacks chat or other tabs. */
function useAutoOpenHeadlinePr(headline: string | undefined, phone: boolean, open: (key: TabKey) => void) {
  const seen = useRef(headline)
  useEffect(() => {
    if (!phone && headline && headline !== seen.current) open(`pr:${headline}`)
    seen.current = headline
  }, [phone, headline, open])
}

/** On desktop, opens tabs for newly subscribed PRs; on phone, the dedicated PRs tab lists them without hijacking other tabs. */
function useAutoOpenSubscribedPrs(phone: boolean, subscribed: ChatDetailsData['subscriptions'], headline: string | undefined, openNewPrs: (urls: string[], ready: boolean) => void) {
  useEffect(() => {
    if (phone || (!subscribed && !headline)) return
    const urls = [...(subscribed?.map((s) => s.url) ?? []), ...(headline ? [headline] : [])]
    openNewPrs(urls, subscribed !== undefined)
  }, [phone, subscribed, headline, openNewPrs])
}

export function ChatDetails({
  data,
  sideChatParent,
  openedSideChat,
  onSideChatOpened,
  sessionId,
  thread,
  threadTitle,
  onClose,
  onGrab,
  onAsk,
  previewSession,
  className,
}: {
  /** The session a running preview's comments and messages belong to (absent in the dev demo). */ previewSession?: PreviewSession
  data: ChatDetailsData
  sideChatParent?: SideChatParent
  openedSideChat?: SideChatSummary
  onSideChatOpened?: () => void
  /** Whose open tabs to remember. Without it they last as long as the panel. */ sessionId?: string
  /** The chat itself, on the phone, where this bar is the only tab row: a pinned first tab named `threadTitle`, selected first, kept mounted. */ thread?: ReactNode
  threadTitle?: string
  onClose?: () => void
  /** An element picked in a running preview, as agent context. */ onGrab?: (snippet: string) => void
  /** An empty state's action: puts a ready request in the composer. */ onAsk?: (text: string) => void
  className?: string
}) {
  const phone = usePhoneThread()
  const initialPanel = phone ? window.__DORKS_PHONE__?.initialPanel : undefined
  const tabs = useOpenTabs(sessionId, undefined, thread !== undefined, initialPanel as TabKey | undefined)
  const onThread = thread !== undefined && (tabs.selected as string) === 'thread'
  // On the phone, the right panel hosts details panels (no horizontal tab strip).
  // When mounted with `initialPanel` (inside the right panel), open straight to it; when mounted as the main chat,
  // keep the chat on 'thread' and forward any in-chat panel asks (PR/Preview/File/Progress) to the native right panel.
  usePhoneNewTab(phone, tabs.add)
  usePhoneSelectPanel(phone, (key) => {
    if (!key) tabs.select('thread' as TabKey)
    else tabs.open(key as TabKey)
  })
  useEffect(() => {
    if (initialPanel) tabs.open(initialPanel as TabKey)
  }, [initialPanel, tabs.open])
  const sideChats = useSideChats(sideChatParent)
  const { open } = tabs
  // A turn's card in the thread asks for its work: bring Progress up (also when the card opened this panel).
  const { reveal } = useProgress()
  useEffect(() => {
    if (reveal !== handledReveal) open('progress')
    handledReveal = reveal
  }, [reveal, open])
  const changes = data.changes ?? []
  const view = data.pullRequest?.view
  const headline = data.pr?.url
  // Every pull request the session has, stacked ones under the PR whose branch they build on.
  const prs = sessionPrs(data)
  // The Changes tab beside a PR: the checkout as it is now, not "no pull request yet".
  const changesLabel = prs.length ? 'Working changes' : undefined
  // A dork's Details asked for one of this session's PRs: its tab, opened or focused.
  const asked = useSyncExternalStore(subscribeAskedPr, readAskedPr, readAskedPr)
  useEffect(() => {
    const url = sessionId && askedPr.get(sessionId)
    if (!url) return
    askedPr.delete(sessionId)
    open(`pr:${url}`)
  }, [sessionId, open, asked])
  useAutoOpenHeadlinePr(headline, phone, open)
  useAutoOpenSubscribedPrs(phone, data.subscriptions, headline, tabs.openNewPrs)
  // A stack's PRs share one tab, named for the stack, showing whichever of its PRs was opened last; before paint, so three tabs
  // never flash up for a stack the agent just opened.
  const { collapse } = tabs
  const stackKey = prs.map((p) => `${p.url}<${p.parent ?? ''}`).join(' ')
  useLayoutEffect(() => {
    collapse((key) => (key.startsWith('pr:') ? stackRoot(prs, key.slice(3)) : undefined))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- prs is rebuilt every render; stackKey is its shape
  }, [stackKey, tabs.keys, collapse])
  // The first time the agent reaches for its computer while the chat is open, show its screen; a chat that opens on a computer
  // already used keeps the tab the owner was on.
  const used = data.computer?.used ?? false
  const wasUsed = useRef({ id: sessionId, used })
  useEffect(() => {
    if (wasUsed.current.id !== sessionId) {
      wasUsed.current = { id: sessionId, used }
      return
    }
    if (used && !wasUsed.current.used) open('computer')
    wasUsed.current = { id: sessionId, used }
  }, [sessionId, used, open])
  const computerAsk = useSyncExternalStore(subscribeAskedComputer, readAskedComputer, readAskedComputer)
  useEffect(() => {
    if (computerAsk !== handledComputer) open('computer')
    handledComputer = computerAsk
  }, [computerAsk, open])
  const [selectedSimulatorUdid, setSelectedSimulatorUdid] = useState<string>()
  const bootedSimulators = useBootedSimulators(data.simulator, (udid) => {
    if (udid) setSelectedSimulatorUdid(udid)
    open('simulator')
  })
  const simulatorAsk = useSyncExternalStore(subscribeAskedSimulator, readAskedSimulator, readAskedSimulator)
  useEffect(() => {
    if (simulatorAsk !== handledSimulator) {
      if (askedSimulatorUdid) setSelectedSimulatorUdid(askedSimulatorUdid)
      open('simulator')
    }
    handledSimulator = simulatorAsk
  }, [simulatorAsk, open])
  // The preview open in Artifacts, by URL. The agent just showed a dev server: bring Artifacts up with it open. Held here, since the
  // tab's content unmounts while hidden.
  const [preview, setPreview] = useState<string>()
  const openPreview = data.previews?.find((s) => s.url === preview)
  useShownServers(
    data.previews,
    (s) => {
      open('artifacts')
      setPreview(s.url)
    },
    sessionId,
  )
  const previewAsk = usePreviewRequest()
  useEffect(() => {
    if (previewAsk.n !== handledPreview && previewAsk.url) {
      open('artifacts')
      setPreview(previewAsk.url)
    }
    handledPreview = previewAsk.n
  }, [previewAsk, open])

  // A file link in the thread: its tab, opened or focused.
  const fileAsk = useFileRequest()
  useEffect(() => {
    if (fileAsk.n !== handledFile && fileAsk.path) open(`file:${fileAsk.path}`)
    handledFile = fileAsk.n
  }, [fileAsk, open])

  // A subagent line in the thread: its chat's tab, opened or focused.
  const agentAsk = useAgentRequest()
  useEffect(() => {
    if (agentAsk.n !== handledAgent && agentAsk.id) open(`agent:${agentAsk.id}`)
    handledAgent = agentAsk.n
  }, [agentAsk, open])

  const { remember } = sideChats
  useEffect(() => {
    if (!openedSideChat) return
    remember(openedSideChat)
    open(`side:${openedSideChat.id}`)
    onSideChatOpened?.()
  }, [open, remember, openedSideChat, onSideChatOpened])

  // Until the session's PRs are listed, a PR tab's state is only not known yet: no GitHub read for it.
  const prsLoaded = data.subscriptions !== undefined
  const label = (key: TabKey): { icon: ReactNode; text: ReactNode; title: string } => {
    if (isSideChatTab(key)) {
      const title = sideChatTitle(key, sideChats.chats)
      return { icon: <MessageSquareIcon />, text: title, title }
    }
    if (key.startsWith('new:')) return { icon: <SearchIcon />, text: 'New tab', title: 'New tab' }
    if (key.startsWith('file:')) {
      const path = key.slice(5)
      return { icon: <FileIcon />, text: path.replace(/\/+$/, '').split('/').pop() || path, title: path }
    }
    if (key.startsWith('agent:')) {
      const title = agentTitle(data.transcript, key.slice(6))
      return { icon: <BotIcon />, text: title, title }
    }
    if (key.startsWith('pr:')) return prTabLabel(key.slice(3), prs, prsLoaded ? data.usePullRequest : undefined)
    const panel = key as Panel
    return { icon: PANEL_ICON[panel], text: PANEL_LABEL[panel], title: PANEL_LABEL[panel] }
  }
  const openPr = (url: string) => open(`pr:${url}`)

  // Report panel asks to the native iPhone host. In the main chat (`!initialPanel`), keep the chat on 'thread'
  // so PRs/Progress/Artifacts open on the Right Panel instead of taking over the chat.
  const activePanelKey = onThread ? null : tabs.selected
  const activePanelTitle = activePanelKey ? label(activePanelKey).title : undefined
  useEffect(() => {
    if (!phone || !sessionId) return
    if (activePanelKey && !initialPanel) {
      postToHost({ kind: 'panel', session: sessionId, key: activePanelKey, title: activePanelTitle })
      tabs.select('thread' as TabKey)
    }
  }, [phone, sessionId, initialPanel, activePanelKey, activePanelTitle, tabs])

  const verifications = data.transcript?.flatMap((block) => (block.kind === 'verificationRun' ? [block.run] : []))
  const prPanel = (url: string) => {
    const isHeadline = url === headline || view?.url === url
    const listed = prs.find((p) => p.url === url)
    return (
      <PanelScroll className="pt-(--bar)">
        {data.usePullRequest && !(isHeadline && data.pullRequest) ? (
          <LivePrPanel url={url} state={listed?.state} usePr={data.usePullRequest} stack={stackOf(prs, url)} verifications={verifications} onOpenPr={openPr} onAsk={onAsk} />
        ) : isHeadline ? (
          <PullRequestPanel changes={changes} pr={data.pr} pullRequest={data.pullRequest} stack={stackOf(prs, url)} verifications={verifications} onOpenPr={openPr} onAsk={onAsk} />
        ) : (
          <PullRequestPanel changes={[]} pr={listed ?? { url }} stack={stackOf(prs, url)} verifications={verifications} onOpenPr={openPr} onAsk={onAsk} />
        )}
      </PanelScroll>
    )
  }

  const sidePanel = (key: TabKey) => {
    if (!isSideChatTab(key)) return undefined
    if (!sideChatParent) return <EmptyState face="sad" title="Side chat unavailable" />
    return (
      <SideChat
        parent={sideChatParent}
        chatId={key.slice(key.indexOf(':') + 1)}
        draft={key.startsWith('side-draft:')}
        onSaved={(chat) => {
          sideChats.remember(chat)
          if (key.startsWith('side-draft:')) tabs.replace(key, `side:${chat.id}`)
        }}
      />
    )
  }
  const panel = (key: TabKey) => {
    if (key.startsWith('new:'))
      return (
        <NewTab
          prs={prs}
          sideChats={sideChats.chats}
          onNewSideChat={() => tabs.replace(key, `side-draft:${crypto.randomUUID()}`)}
          onOpenSideChat={(id) => tabs.replace(key, `side:${id}`)}
          artifacts={data.artifacts ?? []}
          previews={data.previews ?? []}
          simulators={bootedSimulators}
          panels={PANELS}
          panelLabel={(p) => PANEL_LABEL[p]}
          panelIcon={(p) => PANEL_ICON[p]}
          onOpen={(target) => tabs.replace(key, target)}
          onOpenPreview={(s) => {
            setPreview(s.url)
            tabs.replace(key, 'artifacts')
          }}
          onOpenSimulator={(udid) => {
            setSelectedSimulatorUdid(udid)
            tabs.replace(key, 'simulator')
          }}
        />
      )
    if (key.startsWith('pr:')) return prPanel(key.slice(3))
    if (key.startsWith('agent:')) return <AgentThread id={key.slice(6)} blocks={data.transcript ?? []} />
    if (key.startsWith('file:')) return <FileView path={key.slice(5)} read={data.openFile} />
    switch (key as Panel) {
      case 'progress':
        return <ProgressPanel turns={data.progress ?? []} tasks={data.tasks} />
      case 'artifacts':
        return openPreview ? (
          <PreviewBrowser server={openPreview} onBack={() => setPreview(undefined)} onGrab={onGrab} session={previewSession} />
        ) : (
          <Artifacts artifacts={data.artifacts ?? []} changes={changes} previews={data.previews ?? []} onOpenChanges={() => open('changes')} onOpenPreview={(s) => setPreview(s.url)} onAsk={onAsk} />
        )
      case 'changes':
        return (
          <PanelScroll className="pt-(--bar)">
            {/* The checkout as it is now, committed or not: with a PR, this is also what has not reached it yet. */}
            <PullRequestPanel changes={changes} onAsk={onAsk} emptyLabel={changesLabel} />
          </PanelScroll>
        )
      case 'files':
        return data.workspace ? (
          <Suspense>
            <Files source={data.workspace} />
          </Suspense>
        ) : (
          <EmptyState face="asleep" title="No sandbox files here" />
        )
      case 'computer':
        if (data.local) return <EmptyState face="calm" title="No separate computer" description={`This worker runs on ${HERE}, so its apps open on your own screen.`} />
        return (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <ComputerView source={data.computer} />
          </div>
        )
      case 'simulator':
        return (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <IosSimulatorView source={data.simulator} selectedUdid={selectedSimulatorUdid} />
          </div>
        )
    }
  }

  return (
    <>
      <aside
        aria-label="Chat details"
        data-details-panel={detailsPanelAttr(onThread)}
        className={['flex h-full min-h-0 min-w-0 flex-col border-l border-border [--details-edge:10px] [--details-text:18px]', className].filter(Boolean).join(' ')}
      >
        <Tabs value={tabs.selected} onValueChange={(value) => tabs.select(value as TabKey)} className="min-h-0 min-w-0 flex-1 gap-0">
          {/* 48px, matching PageHeader: labels sit on the chat title's 24px line. On the phone, the native right-panel button menu replaces the tab strip. */}
          {!phone && (
            <div data-tauri-drag-region="deep" className="relative z-20 flex h-12 min-w-0 shrink-0 items-center gap-0.5 px-(--details-edge)">
              <TabsList className="h-7! min-w-0 justify-start gap-0.5 overflow-x-auto rounded-none bg-transparent p-0 [scrollbar-width:none]">
                {thread !== undefined && (
                  <TabsTrigger value="thread" title={threadTitle} className={`${TAB_CLASS} max-w-48`}>
                    <MessageSquareIcon />
                    <span className="truncate">{threadTitle || 'Chat'}</span>
                  </TabsTrigger>
                )}
                {tabs.keys.map((key) => {
                  const { icon, text, title } = label(key)
                  const onIntent = key.startsWith('pr:') && key !== tabs.selected ? () => data.prefetchPullRequest?.(key.slice(3)) : undefined
                  return (
                    <OpenTab key={key} value={key} icon={icon} title={title} onClose={() => tabs.close(key)} onIntent={onIntent}>
                      {text}
                    </OpenTab>
                  )
                })}
                <Tip label="New tab">
                  <Button variant="ghost" size="icon-sm" className={`shrink-0 ${ACTION} size-7!`} aria-label="New tab" onClick={tabs.add}>
                    <PlusIcon />
                  </Button>
                </Tip>
              </TabsList>
              {onClose && (
                <Tip label="Hide chat details">
                  <Button variant="ghost" size="icon-sm" className={`ml-auto shrink-0 ${ACTION} size-7!`} aria-label="Hide chat details" onClick={onClose}>
                    <IconSidebarHiddenRightWide className="size-[18px]" />
                  </Button>
                </Tip>
              )}
            </div>
          )}
          {thread !== undefined && <div className={onThread ? 'flex min-h-0 min-w-0 flex-1' : 'hidden'}>{thread}</div>}
          {tabs.keys.map((key) => {
            const waitingForMessages = data.transcriptLoading && (key === 'progress' || key.startsWith('agent:'))
            const waitingForArtifacts = key === 'artifacts' && data.artifactsLoading && !data.artifacts?.length && !data.previews?.length && !changes.length
            return (
              <TabsContent key={key} value={key} className="flex min-h-0 flex-col">
                {waitingForMessages || waitingForArtifacts ? <PanelLoader label={waitingForMessages ? 'Loading messages' : 'Loading artifacts'} /> : (sidePanel(key) ?? panel(key))}
              </TabsContent>
            )
          })}
        </Tabs>
      </aside>
    </>
  )
}

function sideChatTitle(key: TabKey, chats?: SideChatSummary[]) {
  return chats?.find((chat) => key === `side:${chat.id}`)?.title ?? 'Side chat'
}

function isSideChatTab(key: TabKey) {
  return key.startsWith('side:') || key.startsWith('side-draft:')
}

function prTabLabel(url: string, prs: ReturnType<typeof sessionPrs>, usePr: ChatDetailsData['usePullRequest']) {
  const pr = prs.find((p) => p.url === url)
  const number = pr?.number ?? Number(/\/pull\/(\d+)/.exec(url)?.[1])
  const text = number ? `#${number}` : 'Pull request'
  const stack = stackOf(prs, url)
  if (stack) {
    const root = stack[0].number ? `#${stack[0].number}` : ''
    const name = `Stack ${root}`.trim()
    return {
      icon: <TabPrIcon url={url} state={pr?.state} draft={pr?.draft} usePr={usePr} />,
      text: <span className="tabular-nums">{name}</span>,
      title: `${name}: ${stack.map((p) => (p.number ? `#${p.number}` : 'PR')).join(', ')}`,
    }
  }
  return {
    icon: <TabPrIcon url={url} state={pr?.state} draft={pr?.draft} usePr={usePr} />,
    text: <span className="tabular-nums">{text}</span>,
    title: pr?.title ?? text,
  }
}

/**
 * An open tab: the same 28px box selected or not (nothing moves), a grey fill when selected, a lighter one on hover. On hover (or
 * keyboard focus) its icon gives way to an X in the same spot that closes it; a middle click closes it too.
 */
export function OpenTab({ value, icon, title, onClose, onIntent, children }: { value: string; icon: ReactNode; title: string; onClose: () => void; onIntent?: () => void; children: ReactNode }) {
  return (
    <div className="group/tab relative flex-none">
      <TabsTrigger
        value={value}
        title={title}
        onPointerEnter={onIntent}
        onFocus={onIntent}
        className={`${TAB_CLASS} max-w-48 group-hover/tab:text-foreground dark:group-hover/tab:text-foreground group-hover/tab:not-data-active:bg-foreground/[0.04]`}
        onAuxClick={(e) => {
          if (e.button === 1) onClose()
        }}
        onKeyDown={(e) => {
          if (e.key === 'Delete' || e.key === 'Backspace') {
            e.preventDefault()
            onClose()
          }
        }}
      >
        <span className="flex shrink-0 group-hover/tab:invisible group-has-[button:focus-visible]/tab:invisible">{icon}</span>
        <span className="truncate">{children}</span>
      </TabsTrigger>
      <button
        type="button"
        aria-label={`Close ${title}`}
        className="absolute top-1/2 left-[6px] flex size-[18px] -translate-y-1/2 items-center justify-center rounded-[4px] text-muted-foreground opacity-0 group-hover/tab:opacity-100 hover:bg-foreground/[0.08] hover:text-foreground focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-ring"
        onClick={onClose}
      >
        <XIcon className="size-3.5" />
      </button>
    </div>
  )
}

/** A PR tab's icon: the state the session knows, else (with `usePr`) the PR's live read; a skeleton until either is known, never a guessed state. */
function TabPrIcon({ url, state, draft, usePr }: { url: string; state?: PrStatusState; draft?: boolean; usePr?: (url: string) => PullRequestPanelData | undefined }) {
  if (state || !usePr) return <PrIcon state={state} draft={draft} />
  return <LivePrIcon url={url} usePr={usePr} />
}

function LivePrIcon({ url, usePr }: { url: string; usePr: (url: string) => PullRequestPanelData | undefined }) {
  const view = usePr(url)?.view
  return <PrIcon state={view?.state} draft={view?.draft} />
}

/** Only the open PR panel needs GitHub’s full view. */
function LivePrPanel({
  url,
  state,
  usePr,
  stack,
  verifications,
  onOpenPr,
  onAsk,
}: {
  url: string
  state?: PrStatusState
  usePr: (url: string) => PullRequestPanelData | undefined
  stack?: PrStackEntry[]
  verifications?: VerificationRun[]
  onOpenPr: (url: string) => void
  onAsk?: (text: string) => void
}) {
  const live = usePr(url)
  const number = Number(/\/pull\/(\d+)/.exec(url)?.[1]) || undefined
  return <PullRequestPanel changes={[]} pr={{ url, number, state }} pullRequest={live} stack={stack} verifications={verifications} onOpenPr={onOpenPr} onAsk={onAsk} />
}

/** The hide/show buttons: 30px, like the tabs, with the tabs' hover. */
const ACTION = BAR_BUTTON

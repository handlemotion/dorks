import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import type { DesktopOptions } from '@dorks/client'
import { useDorkEvents, useDorksClient, usePullRequest, useSubscriptions, useWorkspaceRoots, useWorkspaceTree } from '@dorks/client/react'
import { resolveSharedImages } from '../components/ChatBlock'
import { ChatDetails } from '../components/ChatDetails'
import { useCloudPlace } from '../components/CloudPlace'
import type { WorkspaceSource } from '../components/chat-details/Files'
import type { PullRequestPanelData } from '../components/PullRequestPanel'
import { AGENT_NAMES, type DorkView } from '../components/SessionChat'
import type { SimulatorSource } from '../components/IosSimulatorView'
import { useDraftSetter } from '../lib/draft'
import { THUMB_WIDTH } from '../lib/images'
import { latestTasks, progressTurns } from '../lib/progress'

const CHANGES_POLL_MS = 4000

function simulatorSourceOf(companion?: { baseUrl: string; token: string }): SimulatorSource | undefined {
  return companion ? { kind: 'companion', baseUrl: companion.baseUrl, token: companion.token } : undefined
}

function prOf(url: string | undefined, state: DorkView['prState']) {
  if (!url) return undefined
  const n = /\/pull\/(\d+)/.exec(url)?.[1]
  return { url, number: n ? Number(n) : undefined, state }
}

function sideChatParentOf(dork: DorkView) {
  if (dork.provider === 'antigravity') return undefined
  return {
    id: dork.id,
    awake: !dork.archived && (dork.state === 'idle' || dork.state === 'working'),
  }
}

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

function useLiveChanges(dorkId: string, enabled: boolean, working: boolean) {
  const client = useDorksClient()
  const query = client.workingChanges(dorkId)
  const subscribe = useCallback((listener: () => void) => (enabled ? query.subscribe(listener) : () => {}), [query, enabled])
  const state = useSyncExternalStore(subscribe, query.getSnapshot)
  const { actions } = client
  useEffect(() => {
    if (!enabled || !working) return
    const timer = setInterval(() => document.visibilityState === 'visible' && actions.refreshWorkingChanges(dorkId), CHANGES_POLL_MS)
    return () => {
      clearInterval(timer)
      actions.refreshWorkingChanges(dorkId)
    }
  }, [actions, dorkId, enabled, working])
  return enabled ? state.data?.files : undefined
}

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

/**
 * Lazily loaded ChatDetails host for the iPhone app's non-chat panels (PRs sheet, Artifacts, Changes, Progress).
 * Kept out of the main chat thread bundle so opening a chat never parses ChatDetails or polls panel endpoints.
 */
export default function PhoneDetailsPanel({ dorkId, dork, seeded }: { dorkId: string; dork: DorkView; seeded?: boolean }) {
  const client = useDorksClient()
  const { actions } = client
  const { view, loading } = useDorkEvents(dorkId)
  const place = useCloudPlace()
  const setText = useDraftSetter(dorkId)
  const images = dork.images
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
  const computerUsed = useMemo(() => view.blocks.some((b) => b.kind === 'tool' && b.name.startsWith('mcp__computer__')), [view.blocks])
  const tasks = useMemo(() => latestTasks(view.blocks), [view.blocks])
  const work = useMemo(() => {
    const transcript = resolveSharedImages(view.blocks, actions.imageUrl).blocks
    return { progress: progressTurns(transcript), tasks, transcript }
  }, [view.blocks, tasks, actions])
  const changes = useLiveChanges(dorkId, true, dork.state === 'working')
  const fetchDesktopUrl = useCallback((opts: DesktopOptions) => actions.desktopUrl(dorkId, opts), [actions, dorkId])
  const interruptAgent = useCallback(() => actions.interrupt(dorkId), [actions, dorkId])
  const subscriptions = useSubscriptions(dorkId)
  const usePr = useCallback((url: string) => useSessionPullRequest(dorkId, url), [dorkId])
  const workspace = useWorkspace(dorkId)
  const openFile = useCallback((path: string) => actions.openWorkspaceFile(dorkId, path), [actions, dorkId])
  const previewSession = { id: dorkId, agent: AGENT_NAMES[dork.provider], provider: dork.provider }

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <ChatDetails
        sessionId={dorkId}
        sideChatParent={sideChatParentOf(dork)}
        data={{
          ...work,
          pr: prOf(dork.prUrl, dork.prState),
          previews: dork.previews?.map((p) => ({ name: p.title ?? `Port ${p.port}`, url: p.url, port: p.port })),
          computer: { awake: dork.state === 'working' || dork.state === 'idle', working: dork.state === 'working', used: computerUsed, fetchUrl: fetchDesktopUrl, interrupt: interruptAgent },
          local: dork.location === 'local',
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
        className="flex-1 border-l-0"
        threadTitle={dork.title}
        onGrab={(snippet) => setText((t) => (t ? `${t}\n\n` : '') + snippet)}
        previewSession={previewSession}
        onAsk={setText}
      />
    </div>
  )
}

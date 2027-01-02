import { createContext, useContext, useEffect, useLayoutEffect, useSyncExternalStore, type ReactNode } from "react";
import {
  toAppError,
  type DorkProperties,
  type McpServerView,
  type SkillView,
  type PullRequestView,
  type SubscriptionView,
  type CommentView,
  type WorkspaceRoot,
  type WorkspaceTree,
  type WorkingChanges,
} from "@dorks/shared";
import type { DorksClient, ConnectionState } from "./client.ts";
import type { QueryState, Store } from "./store.ts";
import type {
  MemberSettings,
  AutomationRunView,
  AutomationView,
  BuildView,
  Dork,
  Me,
  Person,
  RunView,
  Settings,
  SnapshotStatus,
  Usage,
  GithubRepos,
  LocalAccess,
  PhoneStatus,
  SentryProjects,
  GithubConnection,
  DorkMachine,
} from "./types.ts";

const Ctx = createContext<DorksClient | null>(null);

/**
 * Holds the live stream open while mounted (`DorksClient.start`: others may hold the same client's stream too, and only the last to
 * let go closes it). The client is created by the app (it owns the URL and token). A layout effect, so the stream opens before the
 * first reads start (stores subscribe in passive effects): its `hello` then knows they are as new as it.
 */
export function DorksProvider({ client, children }: { client: DorksClient; children: ReactNode }) {
  useLayoutEffect(() => client.start(), [client]);
  return <Ctx.Provider value={client}>{children}</Ctx.Provider>;
}

/** The client, or null outside <DorksProvider> (a design demo that renders app components without a server). */
export function useOptionalDorksClient(): DorksClient | null {
  return useContext(Ctx);
}

export function useDorksClient(): DorksClient {
  const c = useContext(Ctx);
  if (!c) throw new Error("useDorksClient must be used inside <DorksProvider>");
  return c;
}

const useStore = <S,>(store: Store<S>): S => useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);

/** Any store's current value, for a client other than the provider's (the app's home server while it shows another one). */
export const useStoreValue = useStore;

/** Live connection state: stream status and whether the owner token was rejected. */
export function useConnection(): ConnectionState {
  return useStore(useDorksClient().connectionStore);
}

/** Settings with their load status and error, for the connection gate (the data hooks below hide both). */
export function useSettingsState(): QueryState<Settings> {
  return useStore(useDorksClient().settings());
}

/** `undefined` while loading, so a component can tell loading from empty. */
export function useDorks(archived = false): Dork[] | undefined {
  return useStore(useDorksClient().dorks(archived)).data;
}

/** `undefined` while loading, `null` when it does not exist. */
export function useDork(dorkId: string): Dork | null | undefined {
  return useDorkState(dorkId).data;
}

/** The session read, including whether its data is still the sidebar's partial row. */
export function useDorkState(dorkId: string): QueryState<Dork | null> {
  return useStore(useDorksClient().dork(dorkId));
}

/** Who this client is to the server (docs/cloud.md); `undefined` while loading or on an older server. */
export function useMe(): Me | undefined {
  return useStore(useDorksClient().me()).data;
}

const NO_VIEWERS: Person[] = [];

/** Tells the server this client shows `dorkId` while mounted, and returns who looks at it now (this client's own person included). */
export function usePresence(dorkId: string): Person[] {
  const client = useDorksClient();
  useEffect(() => {
    client.viewing(dorkId);
    return () => client.viewing(null);
  }, [client, dorkId]);
  return useStore(client.presenceStore).get(dorkId) ?? NO_VIEWERS;
}

/** Who looks at `dorkId` now, without saying this client shows it (`usePresence` does that, once per open chat). */
export function useViewers(dorkId: string): Person[] {
  return useStore(useDorksClient().presenceStore).get(dorkId) ?? NO_VIEWERS;
}

/** The member's own settings, the same for all their dorks (Settings › General); `undefined` while loading. */
export function useMemberSettings(): MemberSettings | undefined {
  return useStore(useDorksClient().memberSettings()).data;
}

export function useSettings(): Settings | undefined {
  return useStore(useDorksClient().settings()).data;
}

/** The "Prepare Boat" build status with its load state; `undefined` data while loading. */
export function useSnapshotState(): QueryState<SnapshotStatus> {
  return useStore(useDorksClient().snapshot());
}

export function useSnapshot(): SnapshotStatus | undefined {
  return useSnapshotState().data;
}

/** How often a visible page refetches usage. The server caches it for a minute, so most of these are cheap cached reads. */
const USAGE_POLL_MS = 30_000;

/** Usage of the Claude subscription and the Boat plan; `undefined` while loading. Refetched every 30 s while the page is visible, and when it comes back into view. */
export function useUsage(): Usage | undefined {
  const client = useDorksClient();
  useEffect(() => {
    const refresh = () => {
      if (typeof document === "undefined" || document.visibilityState === "visible") void client.refreshUsage();
    };
    const timer = setInterval(refresh, USAGE_POLL_MS);
    const hasDoc = typeof document !== "undefined" && typeof document.addEventListener === "function";
    const hasWin = typeof window !== "undefined" && typeof window.addEventListener === "function";
    if (hasDoc) document.addEventListener("visibilitychange", refresh);
    if (hasWin) window.addEventListener("focus", refresh);
    return () => {
      clearInterval(timer);
      if (hasDoc) document.removeEventListener("visibilitychange", refresh);
      if (hasWin) window.removeEventListener("focus", refresh);
    };
  }, [client]);
  return useStore(client.usage()).data;
}

/** What the GitHub CLI login can see: its user, organizations and repositories; `undefined` while loading. */
const IDLE_STATE: QueryState<never> = { status: "ready", data: undefined, error: undefined };
const IDLE_STORE: Store<QueryState<never>> = { getSnapshot: () => IDLE_STATE, subscribe: () => () => {} };

/** A cloud org's GitHub connection (only the Worker answers `/api/github`: pass `enabled` false elsewhere). */
export function useGithubConnection(enabled = true): QueryState<GithubConnection> | undefined {
  const client = useDorksClient();
  const state = useStore(enabled ? client.githubConnection() : IDLE_STORE);
  return enabled ? (state as QueryState<GithubConnection>) : undefined;
}

export function useGithubRepos(): GithubRepos | undefined {
  return useStore(useDorksClient().githubRepos()).data;
}

/** The connected Sentry organization's projects, for Sentry triggers; `undefined` while loading. */
export function useSentryProjects(): SentryProjects | undefined {
  return useStore(useDorksClient().sentryProjects()).data;
}

/** Local access: the switch and the active permissions; `undefined` while loading. */
export function useLocalAccess(): LocalAccess | undefined {
  return useStore(useDorksClient().localAccess()).data;
}

/** The phone link (docs/mobile.md); `undefined` while loading. */
export function usePhone(): PhoneStatus | undefined {
  return useStore(useDorksClient().phone()).data;
}

/** The MCP servers from Customize; `undefined` while loading. */
export function useMcpServers(): McpServerView[] | undefined {
  return useStore(useDorksClient().mcpServers()).data;
}

/** The skills from Customize; `undefined` while loading. */
export function useSkills(): SkillView[] | undefined {
  return useStore(useDorksClient().skills()).data;
}

export function useSecretNames(): string[] | undefined {
  return useStore(useDorksClient().secretNames()).data;
}

/** Builds (docs/builds.md); `undefined` while loading. */
export function useBuilds(): BuildView[] | undefined {
  return useStore(useDorksClient().builds()).data;
}

/** `undefined` while loading, `null` when it does not exist. */
export function useBuild(id: string): BuildView | null | undefined {
  return useStore(useDorksClient().build(id)).data;
}

export function useRuns(buildId: string): RunView[] | undefined {
  return useStore(useDorksClient().runs(buildId)).data;
}

/** Automations (docs/automations.md); `undefined` while loading. */
export function useAutomations(): AutomationView[] | undefined {
  return useStore(useDorksClient().automations()).data;
}

/** `undefined` while loading, `null` when it does not exist. */
export function useAutomation(id: string): AutomationView | null | undefined {
  return useStore(useDorksClient().automation(id)).data;
}

export function useAutomationRuns(id: string): AutomationRunView[] | undefined {
  return useStore(useDorksClient().automationRuns(id)).data;
}

/** The session's pull request, live from GitHub: `data` null when it has none; `error` when GitHub could not be read. */
export function usePullRequest(dorkId: string, url?: string): QueryState<PullRequestView | null> {
  return useStore(useDorksClient().pullRequest(dorkId, url));
}

/** The git checkouts in the session's sandbox (the Files tab); `error` while it is asleep or unreachable. */
export function useWorkspaceRoots(dorkId: string): QueryState<{ roots: WorkspaceRoot[] }> {
  return useStore(useDorksClient().workspaceRoots(dorkId));
}

/** One checkout's files and their git status. */
export function useWorkspaceTree(dorkId: string, root: string): QueryState<WorkspaceTree> {
  return useStore(useDorksClient().workspaceTree(dorkId, root));
}

/** The session's checkout against its fork point, uncommitted edits included (the Changes tab before a pull request). */
export function useWorkingChanges(dorkId: string): QueryState<WorkingChanges> {
  return useStore(useDorksClient().workingChanges(dorkId));
}

/** The chat's Properties menu: where its agent works and the tools it is given. */
export function useDorkProperties(dorkId: string): QueryState<DorkProperties> {
  return useStore(useDorksClient().properties(dorkId));
}

export function useSubscriptions(dorkId: string): SubscriptionView[] | undefined {
  return useStore(useDorksClient().subscriptions(dorkId)).data;
}

/** The owner's comment threads on the session's previews, live; `undefined` while loading. */
export function useComments(dorkId: string): CommentView[] | undefined {
  return useStore(useDorksClient().comments(dorkId)).data;
}

/** A worker's machine: its size, cost per size and resizes; `undefined` while loading or when the server has none. */
export function useMachine(dorkId: string): DorkMachine | undefined {
  return useStore(useDorksClient().machine(dorkId)).data;
}

export function useDorkEvents(dorkId: string) {
  const feed = useDorksClient().events(dorkId);
  const state = useStore(feed);
  return {
    ...state,
    loadMore: () => feed.loadMore(),
    refresh: () => feed.refresh(),
    send: (text: string, opts?: { prepare?: () => Promise<string> }) => feed.send(text, opts),
    retry: (id: string) => feed.retry(id),
    discard: (id: string) => feed.discard(id),
    answerQuestion: feed.answerQuestion.bind(feed),
  };
}

export const errorMessage = (e: unknown) => toAppError(e).message;
export const errorCode = (e: unknown) => toAppError(e).code;

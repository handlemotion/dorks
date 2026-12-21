import type {
  AutomationInput,
  AutomationRunView,
  AutomationTarget,
  AutomationView,
  CommentView,
  DorkMode,
  DorkProperties,
  McpServerInput,
  McpServerView,
  MergeMethod,
  PullRequestView,
  SkillView,
  SubscriptionView,
  WorkspaceRoot,
  WorkspaceTree,
  WorkingChanges,
  VaultItemView,
} from "@dorks/shared";
import { EventsFeed } from "./events.ts";
import { createApi, ApiError, type ApiConfig, type DesktopOptions, type NewComment } from "./http.ts";
import { connectLive, type LiveStatus } from "./live.ts";
import { connectCloudLive, followSession, type CloudLiveConfig, type SessionCursor } from "./cloud-live.ts";
import { reconnectAll } from "@dorks/shared/s2Reader";
import type { ReadGrant } from "@dorks/shared/s2Reader";
import { Query, type Optimistic, type QueryOptions, type Store } from "./store.ts";
import type { LinkCard } from "@dorks/shared";
import type { Roster, RosterView } from "@dorks/shared/roster";
import type {
  BuildInput,
  BuildVarInput,
  BuildView,
  CreateDorkInput,
  Dork,
  LiveMessage,
  Me,
  Person,
  PrRefInput,
  RunView,
  Settings,
  SettingsPatch,
  AccountScope,
  AgentAccounts,
  ConnectProvider,
  SnapshotStatus,
  Usage,
  GithubConnection,
  GithubRepos,
  SentryProjects,
  LocalAccess,
  LocalDecision,
  PhoneStatus,
  CloudPlaces,
  CloudEntitlements,
  CloudStatus,
  CloudAccount,
  CloudOrgAction,
  CloudOrgDetail,
  CloudInvitation,
  InputAnswer,
  MergeAnswer,
  ApprovalAnswer,
  VaultAnswer,
  VaultItemInput,
  VaultItemPatch,
  MemberSettings,
  DorkMachine,
  Provider,
} from "./types.ts";

export interface ClientConfig extends ApiConfig {
  /** A per-client presence identifier, supplied by runtimes without Web Crypto. */
  clientId?: string;
  /** Events fetched for a transcript's first (newest) page. */
  pageSize?: number;
  /** Events fetched per older page (`loadMore`); the server caps a page at 200, a cloud org's Worker at 500. Default: 150, or `pageSize` when that is larger. */
  olderPageSize?: number;
  /** Delay before retry n of a failed read and before reconnect attempt n of the live stream. */
  retryDelay?: (n: number) => number;
  /** Where shared images load from (`<imageBaseUrl>/images/:id`); default `baseUrl`. Another server reached through this one serves them elsewhere. */
  imageBaseUrl?: string;
  /**
   * A Dorks Cloud org (Teams plan) served by the Worker: live updates come from s2 (cloud-live.ts) instead of `/api/live`,
   * and an open transcript receives its events from its session's stream. REST is the same.
   */
  cloud?: CloudLiveConfig;
}

export interface ConnectionState {
  live: LiveStatus;
  /** The server answered 401: the owner token is wrong, and nothing will succeed until the app supplies a new one. */
  unauthorized: boolean;
}

/** One cached read's optimistic change, by its key; `until`: kept until the server's data says this (see Query.optimistic). */
type Apply = (data: never) => unknown;
type Until = ((data: never) => boolean) | undefined;
type Edit = [key: string, apply: Apply, until?: Until];

const defaultRetry = (n: number) => Math.min(15_000, 1000 * 2 ** n);

/** A read nothing has shown for this long is dropped (its data, its folded transcript), so a long-open app does not keep every chat ever visited. */
const IDLE_MS = 5 * 60_000;
/** Transcripts kept past `IDLE_MS` anyway, the most recently left first: going back to a recent chat stays instant. */
const KEEP_IDLE_FEEDS = 3;
const SWEEP_EVERY_MS = 60_000;

/**
 * The page is in a hidden window or tab (a desktop window closed to the menu bar). Never true outside a browser, nor for a page that
 * has focus: the desktop shell's WebKit can go on reporting `hidden` after its window shows again, and a chat the owner is looking
 * at then froze until something else read it (#229).
 */
const pageHidden = () => typeof document !== "undefined" && document.visibilityState === "hidden" && !document.hasFocus();
/** While the page reads as hidden, transcripts that advanced are still caught up this often: once a few seconds, not every token. */
const HIDDEN_TAIL_MS = 5_000;

/**
 * Everything the UI reads and writes, over loopback HTTP + the `/api/live` SSE stream (for a cloud org, s2 streams: cloud-live.ts). Framework-agnostic: each read is a
 * `Store` (the `useSyncExternalStore` contract), so React hooks in ./react.tsx are thin and other UIs can use it directly.
 * Live messages are invalidations, read again over HTTP, except a local server's transcript rows, which an open chat folds in as they come.
 */
export class DorksClient {
  readonly api;
  private readonly cfg: ClientConfig;
  private readonly queries = new Map<string, Query<unknown>>();
  private readonly feeds = new Map<string, EventsFeed>();
  /** Link cards by URL (actions.linkCard): the server reads a page once a day, the chat once per client. */
  private readonly linkCards = new Map<string, Promise<LinkCard>>();
  /** Where each cloud transcript's s2 read stands: following it again resumes there. */
  private readonly cursors = new Map<string, SessionCursor>();
  /** Each cloud transcript's last read grant, reused while valid when the chat is opened again. */
  private readonly grants = new Map<string, ReadGrant>();
  private closeLive: (() => void) | undefined;
  /** A cloud team's presence heartbeat (cloud-live.ts); undefined elsewhere. */
  private beat: (() => void) | undefined;
  private connection: ConnectionState = { live: "connecting", unauthorized: false };
  private readonly connListeners = new Set<() => void>();
  private readonly qopts: QueryOptions;
  private lastSweep = Date.now();
  /** This tab's id for presence (docs/cloud.md): random per client, never stored. */
  readonly clientId: string;
  /** Who looks at each dork, as the live stream last said; replaced at every `hello`. */
  private presence = new Map<string, Person[]>();
  private readonly presenceListeners = new Set<() => void>();
  /** The dork this client shows, told to the server again after each reconnect. */
  private viewingDorkId: string | null = null;
  /** A `hello` arrived since `start()`: later ones are reconnections. */
  private greeted = false;
  /** How many `start()` calls hold the live stream open. */
  private holders = 0;
  /** When `start()` opened the live stream. */
  private startedAt = 0;
  /** Transcripts that advanced while the page was hidden: tailed once it shows again, not on every streamed token. */
  private readonly staleFeeds = new Set<string>();
  private staleTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly flushStale = () => {
    clearTimeout(this.staleTimer);
    this.staleTimer = undefined;
    for (const id of this.staleFeeds) this.feeds.get(id)?.requestTail();
    this.staleFeeds.clear();
  };
  private hiddenAt = 0;
  private readonly onVisibility = () => {
    if (pageHidden()) {
      this.hiddenAt ||= Date.now();
      return;
    }
    // A cloud org's s2 reads may have died while the app was in the background (a sleeping laptop, a network change) without
    // knowing it yet: open them again at once instead of waiting for their idle check.
    if (this.cfg.cloud && this.hiddenAt && Date.now() - this.hiddenAt > 10_000) reconnectAll();
    this.hiddenAt = 0;
    this.flushStale();
  };
  private readonly onOnline = () => {
    if (this.cfg.cloud) reconnectAll();
  };

  constructor(config: ClientConfig) {
    this.cfg = config;
    this.clientId = config.clientId ?? Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("");
    this.api = createApi(config);
    this.qopts = { retryDelay: config.retryDelay ?? defaultRetry, onUnauthorized: () => this.setConnection({ unauthorized: true }) };
  }

  /** Reopen cloud reads when a native app returns to the foreground. */
  reconnect() {
    this.onOnline();
    this.flushStale();
  }

  /**
   * Holds the live stream open: it opens with the first holder and closes when the last one lets go (the returned function, safe to
   * call twice). Several parts of an app may need the same client's stream (the provider of the screen it shows, the cloud place
   * that watches the home server's session): none of them can close it under another.
   */
  start(): () => void {
    this.holders++;
    this.open();
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      if (--this.holders === 0) this.close();
    };
  }

  private open() {
    if (this.closeLive) return;
    this.greeted = false;
    this.startedAt = Date.now();
    if (typeof document !== "undefined") document.addEventListener?.("visibilitychange", this.onVisibility);
    if (typeof window !== "undefined") window.addEventListener?.("focus", this.onVisibility);
    if (typeof window !== "undefined") window.addEventListener?.("online", this.onOnline);
    const onStatus = (live: LiveStatus) => {
      // A connection that failed before its first hello is retried from a later time: that hello must resync everything.
      if (live === "offline" || live === "unauthorized") this.greeted = true;
      this.setConnection({ live, ...(live === "unauthorized" ? { unauthorized: true } : {}) });
    };
    const onMessage = (m: LiveMessage) => this.onLive(m);
    if (this.cfg.cloud) {
      const live = connectCloudLive({
        cloud: this.cfg.cloud,
        token: this.cfg.token,
        credentials: this.cfg.credentials,
        client: this.clientId,
        viewing: () => this.viewingDorkId,
        fetch: this.cfg.fetch,
        backoff: this.cfg.retryDelay,
        onStatus,
        onMessage,
      });
      this.beat = live.beat;
      this.closeLive = live.close;
    } else if (!this.cfg.directCloud) {
      this.closeLive = connectLive({ baseUrl: this.cfg.baseUrl, token: this.cfg.token ?? "", client: this.clientId, fetch: this.cfg.fetch, backoff: this.cfg.retryDelay, onStatus, onMessage });
    }
  }

  /** Closes the live stream now, whoever holds it (the app is going away). */
  close() {
    this.holders = 0;
    if (this.closeLive) this.setConnection({ live: "connecting" }); // no stream: never claim to be live
    if (typeof document !== "undefined") document.removeEventListener?.("visibilitychange", this.onVisibility);
    if (typeof window !== "undefined") window.removeEventListener?.("focus", this.onVisibility);
    if (typeof window !== "undefined") window.removeEventListener?.("online", this.onOnline);
    clearTimeout(this.staleTimer);
    this.staleTimer = undefined;
    this.closeLive?.();
    this.closeLive = undefined;
    this.beat = undefined;
  }

  readonly connectionStore: Store<ConnectionState> = {
    getSnapshot: () => this.connection,
    subscribe: (l) => {
      this.connListeners.add(l);
      return () => void this.connListeners.delete(l);
    },
  };

  private setConnection(patch: Partial<ConnectionState>) {
    const next = { ...this.connection, ...patch };
    if (next.live === this.connection.live && next.unauthorized === this.connection.unauthorized) return;
    this.connection = next;
    for (const l of [...this.connListeners]) l();
  }

  private query<T>(key: string, fetcher: () => Promise<T>): Query<T> {
    this.sweep();
    let q = this.queries.get(key) as Query<T> | undefined;
    if (!q) {
      q = new Query(fetcher, this.qopts);
      this.queries.set(key, q as Query<unknown>);
    }
    return q;
  }

  /** Drops reads nothing has shown for `IDLE_MS` (at most once a minute, on the next read). A later read starts them afresh. */
  private sweep() {
    const now = Date.now();
    if (now - this.lastSweep < SWEEP_EVERY_MS) return;
    this.lastSweep = now;
    const old = (idleSince: number | undefined) => idleSince !== undefined && now - idleSince > IDLE_MS;
    for (const [key, q] of this.queries) if (old(q.idleSince)) this.queries.delete(key);
    const idleFeeds = [...this.feeds].filter(([, f]) => f.idleSince !== undefined).sort(([, a], [, b]) => b.idleSince! - a.idleSince!);
    for (const [id, f] of idleFeeds.slice(KEEP_IDLE_FEEDS)) {
      if (!old(f.idleSince)) continue;
      this.feeds.delete(id);
      this.staleFeeds.delete(id);
      this.cursors.delete(id);
      this.grants.delete(id);
    }
  }

  /** Forgets everything cached for a session (it was deleted). */
  private forget(dorkId: string) {
    this.feeds.delete(dorkId);
    this.staleFeeds.delete(dorkId);
    this.cursors.delete(dorkId);
    this.grants.delete(dorkId);
    for (const key of this.queries.keys()) if (key.split(":")[1] === dorkId) this.queries.delete(key);
  }

  /** The live stream says a transcript advanced: catch up now, or, while the page is hidden, a few seconds later. */
  private tailFeed(dorkId: string) {
    const feed = this.feeds.get(dorkId);
    if (!feed) return;
    if (!pageHidden()) return feed.requestTail();
    this.staleFeeds.add(dorkId);
    this.staleTimer ??= setTimeout(this.flushStale, HIDDEN_TAIL_MS);
  }

  /** A cloud change, then everything cloud read again (also when it fails: the relay may have taken part of it). */
  private async cloudThen<T>(f: () => Promise<T>): Promise<T> {
    try {
      return await f();
    } finally {
      this.invalidate("cloud");
    }
  }

  private invalidate(prefix: string) {
    for (const [key, q] of this.queries) if (key === prefix || key.startsWith(`${prefix}:`)) q.invalidate();
  }

  /**
   * A write that shows at once: each read in `edits` (by key, when it is cached) shows its change now, the request runs, and then
   * the change is confirmed (kept until fresh reads have it) or, when the server refuses it or `keep` says it did not happen, taken
   * back. Either way the edited reads, and `refetch`, are read again.
   */
  private async optimistic<R>(edits: Edit[], run: () => Promise<R>, opts: { refetch?: string[]; keep?: (r: R) => boolean } = {}): Promise<R> {
    const applied: Optimistic[] = [];
    for (const [key, apply, until] of edits) {
      const q = this.queries.get(key) as Query<unknown> | undefined;
      if (q) applied.push(q.optimistic(apply as (d: unknown) => unknown, until as ((d: unknown) => boolean) | undefined));
    }
    try {
      const r = await run();
      for (const a of applied) opts.keep && !opts.keep(r) ? a.rollback() : a.settle();
      return r;
    } catch (e) {
      for (const a of applied) a.rollback();
      throw e;
    } finally {
      for (const [key] of edits) this.queries.get(key)?.invalidate();
      for (const prefix of opts.refetch ?? []) this.invalidate(prefix);
    }
  }

  /** The dork as the client last read it: its own read, else its row in a list. */
  private cachedDork(id: string): Dork | undefined {
    const own = this.queries.get(`dork:${id}`)?.data as Dork | null | undefined;
    if (own) return own;
    for (const key of ["dorks:false", "dorks:true"]) {
      const row = (this.queries.get(key)?.data as Dork[] | undefined)?.find((d) => d.id === id);
      if (row) return row;
    }
    return undefined;
  }

  /** Edits one dork wherever it is cached: its own read and its row in both lists. */
  private dorkEdits(id: string, change: (d: Dork) => Dork, recorded?: (d: Dork) => boolean): Edit[] {
    const list = (rows: Dork[]) => rows.map((d) => (d.id === id ? change(d) : d));
    const own = (d: Dork | null) => d && change(d);
    const inList = recorded && ((rows: Dork[]) => rows.every((d) => d.id !== id || recorded(d)));
    const inOwn = recorded && ((d: Dork | null) => !d || recorded(d));
    return [
      ["dorks:false", list as Apply, inList as Until],
      ["dorks:true", list as Apply, inList as Until],
      [`dork:${id}`, own as Apply, inOwn as Until],
    ];
  }

  /**
   * Starts the reads a screen shows before it mounts (a chat about to open: its row, its newest page), so it opens with them in hand
   * or in flight. A dork's own read starts from its row in the list.
   */
  prefetchDork(id: string) {
    this.dork(id).prefetch();
    this.events(id).prefetch();
  }

  /** The reads every screen of the app shows (the sidebar's), started together with the settings the connection gate waits for. */
  prefetchApp() {
    this.dorks(false).prefetch();
    this.me().prefetch();
  }

  private onHello() {
    if (!this.cfg.cloud) this.setPresence(new Map()); // a cloud team's presence has its own stream, which keeps it current
    this.sendViewing();
    // Everything is read again, except, for a cloud org, at the first hello of the first connection, what was read since the
    // stream opened: the org feed reads from the time `start()` made its reader, so it has every change after those reads
    // began, and reading them twice on startup only queues the next screen's reads behind them (a browser opens 6
    // connections a host). `/api/live` replays nothing from before its request reached the server, so it always resyncs.
    // DorksProvider opens the stream before anything subscribes. Nor, at the first hello, the Dorks Cloud account's reads (`cloud:*`:
    // its places, invitations): `/api/live` never carries their changes (they are polled; a sign-in or out is `settings`), so the
    // stream opening says nothing about them, and each is a round trip to Dorks Cloud taking a connection the first screen needs.
    const first = !this.greeted;
    const kept = (key: string, q: { startedAt: number }) => first && (key.startsWith("cloud:") || (!!this.cfg.cloud && q.startedAt >= this.startedAt));
    this.greeted = true;
    for (const [key, q] of this.queries) if (!kept(key, q)) q.invalidate();
    for (const id of this.feeds.keys()) this.tailFeed(id);
  }

  private onLive(m: LiveMessage) {
    switch (m.t) {
      case "hello":
        this.onHello();
        break;
      case "dorks":
        this.invalidate("dorks");
        this.invalidate("automation-runs"); // a run names its session, its title and state
        break;
      case "dork":
        this.dorkChanged(m.dorkId);
        break;
      case "events":
        // The rows themselves when the server sent them: folded in at once, no read (and nothing for the connection limit to queue).
        if (m.events) this.feeds.get(m.dorkId)?.push(m.events);
        else this.tailFeed(m.dorkId);
        break;
      case "comments":
        this.invalidate(`comments:${m.dorkId}`);
        break;
      case "subscriptions":
        this.invalidate(`subs:${m.dorkId}`);
        this.invalidate(`pr:${m.dorkId}`);
        break;
      case "settings":
        this.invalidate("settings");
        this.invalidate("pr"); // a new GitHub login may see a PR the old one could not
        this.invalidate("github-repos");
        this.invalidate("sentry-projects");
        this.invalidate("secrets");
        this.invalidate("vault");
        // A connection came or went: the roster's available models and picks follow it.
        this.invalidate("roster");
        this.invalidate("mcp-servers");
        this.invalidate("skills");
        this.invalidate("local-access");
        this.invalidate("phone");
        this.invalidate("cloud");
        break;
      case "snapshot":
        this.invalidate("snapshot");
        break;
      case "builds":
        this.invalidate("builds");
        break;
      case "build":
        this.invalidate(`build:${m.buildId}`);
        this.invalidate(`runs:${m.buildId}`);
        break;
      case "presence": {
        const next = new Map(this.presence);
        next.set(m.dorkId, m.viewers);
        if (!m.viewers.length) next.delete(m.dorkId);
        this.setPresence(next);
        break;
      }
      case "automations":
        this.invalidate("automations");
        this.invalidate("automation");
        this.invalidate("automation-runs");
        break;
    }
  }

  private dorkChanged(dorkId: string) {
    this.invalidate(`dork:${dorkId}`);
    this.invalidate(`machine:${dorkId}`);
    // The org runtime (a cloud org) only says which session changed: its row in the lists moved too (state, preview, title).
    if (!this.cfg.cloud) return;
    // Its open transcript catches up too: s2 alone carries it, and a read that is not placed yet or stalled (a new session's,
    // while its box starts) would otherwise leave the first message out until the next send.
    this.changedFeeds.add(dorkId);
    this.invalidateListsSoon();
  }

  private listsTimer: ReturnType<typeof setTimeout> | undefined;
  /** Cloud sessions that changed since the lists were last read again: their open transcripts are tailed with them. */
  private readonly changedFeeds = new Set<string>();
  /** The session lists read again once for a burst of cloud session changes (a turn sends several), at most every 750 ms. */
  private invalidateListsSoon() {
    this.listsTimer ??= setTimeout(() => {
      this.listsTimer = undefined;
      this.invalidate("dorks");
      for (const id of this.changedFeeds) this.tailFeed(id);
      this.changedFeeds.clear();
    }, 750);
  }

  private setPresence(next: Map<string, Person[]>) {
    this.presence = next;
    for (const l of [...this.presenceListeners]) l();
  }

  /** A cloud team's presence heartbeat says what this client shows (cloud-live.ts); nothing else keeps presence. */
  private sendViewing() {
    this.beat?.();
  }

  /** This client now shows `dorkId` (null: none). Teammates see it in the chat's header. */
  viewing(dorkId: string | null) {
    if (dorkId === this.viewingDorkId) return;
    this.viewingDorkId = dorkId;
    this.sendViewing();
  }

  /** Who looks at a dork now (this client's own person included). */
  readonly presenceStore: Store<Map<string, Person[]>> = {
    getSnapshot: () => this.presence,
    subscribe: (l) => {
      this.presenceListeners.add(l);
      return () => void this.presenceListeners.delete(l);
    },
  };

  // ---- reads (stores) ----

  /** Who this client is to the server (docs/cloud.md): the local owner, or a teammate with a role. */
  me() {
    return this.query<Me>("me", () => this.api.me());
  }

  dorks(archived = false) {
    return this.query(`dorks:${archived}`, () => this.api.listDorks(archived));
  }

  /** `null` when the server says it does not exist. */
  dork(id: string) {
    const q = this.query<Dork | null>(`dork:${id}`, async () => {
      try {
        return await this.api.getDork(id);
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return null;
        throw e;
      }
    });
    // Opened from the sidebar: show its row at once; the read fills in what a list row lacks (the queue, the commands).
    if (q.data === undefined) {
      const row = this.cachedDork(id);
      if (row) q.seed(row);
    }
    return q;
  }

  settings() {
    return this.query<Settings>("settings", () => this.api.getSettings());
  }

  /** The base-snapshot build ("Prepare Boat"). The live stream refreshes it at every step. */
  snapshot() {
    return this.query<SnapshotStatus>("snapshot", () => this.api.getSnapshot());
  }

  /** Claude subscription and Boat plan usage (the server caches it for a minute). `useUsage` refreshes it while the page is visible. */
  usage() {
    return this.query<Usage>("usage", () => this.api.getUsage());
  }

  /** Refetch usage now, if anything shows it. */
  refreshUsage() {
    this.invalidate("usage");
  }

  /** What the GitHub CLI's login can see (the server caches it briefly). Refetched when settings change. */
  githubRepos() {
    return this.query<GithubRepos>("github-repos", () => this.api.getGithubRepos());
  }

  /** A cloud org's GitHub connection: the Dorks Agents app's installations (`GET /api/github`, on the Worker only). */
  githubConnection() {
    return this.query<GithubConnection>("github-connection", () => this.api.getGithubConnection());
  }

  secretNames() {
    return this.query<string[]>("secrets", () => this.api.listSecrets());
  }

  /** The member's model roster (docs/roster.md): what their dorks pick models from, read against what is connected now. */
  roster() {
    return this.query<RosterView>("roster", () => this.api.getRoster());
  }

  /** The member's own settings, the same for all their dorks (Settings › General): when finished workers are marked done. */
  memberSettings() {
    return this.query<MemberSettings>("member-settings", () => this.api.getMemberSettings());
  }

  /** The vault's items the reader sees (docs/vault.md): the org's shared ones and their own personal ones, never a value. */
  vault() {
    return this.query<VaultItemView[]>("vault", async () => (await this.api.listVault()).items);
  }

  /** The projects the `sentry` plugin's token sees; `error` says why there are none. Refetched when settings (and plugins) change. */
  sentryProjects() {
    return this.query<SentryProjects>("sentry-projects", async () => {
      try {
        return await this.api.getSentryProjects();
      } catch (e) {
        if (e instanceof ApiError && e.code !== "forbidden") return { projects: [], error: e.message };
        throw e;
      }
    });
  }

  /** One of the session's pull requests (`url`; default its latest), live from GitHub; `null` when it has none. Refetched when the poller sees a PR change. */
  pullRequest(dorkId: string, url?: string) {
    return this.query<PullRequestView | null>(url ? `pr:${dorkId}:${url}` : `pr:${dorkId}`, async () => {
      try {
        return await this.api.getPullRequest(dorkId, url);
      } catch (e) {
        if (e instanceof ApiError && e.status === 404 && e.code === "not_found") return null;
        throw e;
      }
    });
  }

  /** The MCP servers from Customize: names of headers and variables, never their values. */
  /** Local access: the switch and the sessions allowed to use this computer (docs/local-access.md). */
  localAccess() {
    return this.query<LocalAccess>("local-access", () => this.api.localAccess());
  }

  /** The phone link: paired or not, the link's state and a pairing in progress. Refreshed with settings. */
  phone() {
    return this.query<PhoneStatus>("phone", () => this.api.phone());
  }
  /** The Dorks Cloud account this server is signed in to. Refreshed with settings. */
  cloud() {
    return this.query<CloudStatus>("cloud", () => this.api.cloud());
  }
  /** The account's organizations and servers (its Macs, and the servers Dorks runs for its Teams orgs); refreshed with `cloud`. */
  cloudPlaces() {
    return this.query<CloudPlaces>("cloud:places", () => this.api.cloudPlaces());
  }
  /** Settings › Account: the account read fresh from the cloud, and its sessions; refreshed with `cloud`. */
  cloudAccount() {
    return this.query<CloudAccount>("cloud:account", () => this.api.cloudAccount());
  }
  /** An organization's members and invitations (team management). */
  cloudOrg(orgId: string) {
    return this.query<CloudOrgDetail>(`cloud:org:${orgId}`, () => this.api.cloudOrgDetail(orgId));
  }
  /** Invitations waiting for the signed-in account. */
  cloudInvitations() {
    return this.query<CloudInvitation[]>("cloud:invitations", () => this.api.cloudMyInvitations());
  }
  /** Reads the account's places again (a Mac came online, a teammate added a server). */
  refreshCloudPlaces() {
    this.invalidate("cloud:places");
  }
  /** An org's plan and limits (Dorks Cloud's entitlements): members, the Teams trial, the production-like testing allowance. */
  cloudEntitlements(orgId: string) {
    return this.query<CloudEntitlements>(`cloud-entitlements:${orgId}`, () => this.api.cloudEntitlements(orgId));
  }
  refreshCloudEntitlements() {
    this.invalidate("cloud-entitlements");
  }
  mcpServers() {
    return this.query<McpServerView[]>("mcp-servers", () => this.api.listMcpServers());
  }
  /** The skills from Customize (docs/skills.md), shared by every sandbox. */
  skills() {
    return this.query<SkillView[]>("skills", () => this.api.listSkills());
  }
  /** The Files tab: the checkouts in the session's sandbox, and one checkout's files. Read again by `actions.refreshWorkspace`. */
  workspaceRoots(dorkId: string) {
    return this.query<{ roots: WorkspaceRoot[] }>(`workspace:${dorkId}`, () => this.api.workspaceRoots(dorkId));
  }
  workspaceTree(dorkId: string, root: string) {
    return this.query<WorkspaceTree>(`workspace:${dorkId}:${root}`, () => this.api.workspaceTree(dorkId, root));
  }
  /** The Changes tab before a pull request (`#` is never in a root id, so this key is no checkout's). */
  workingChanges(dorkId: string) {
    return this.query<WorkingChanges>(`workspace:${dorkId}:#changes`, () => this.api.workingChanges(dorkId));
  }

  /** The chat's Properties menu (packages/shared/src/properties.ts). */
  properties(dorkId: string) {
    return this.query<DorkProperties>(`props:${dorkId}`, () => this.api.dorkProperties(dorkId));
  }

  subscriptions(dorkId: string) {
    return this.query<SubscriptionView[]>(`subs:${dorkId}`, () => this.api.listSubscriptions(dorkId));
  }

  /** The size a worker's box is on, what each size cost and its resizes (Grow on Demand); read again when the worker changes. */
  machine(dorkId: string) {
    return this.query<DorkMachine>(`machine:${dorkId}`, () => this.api.getMachine(dorkId));
  }

  /** The owner's comment threads on the session's running previews, and the agent's replies (oldest first). */
  comments(dorkId: string) {
    return this.query<CommentView[]>(`comments:${dorkId}`, () => this.api.listComments(dorkId));
  }

  events(dorkId: string): EventsFeed {
    this.sweep();
    let f = this.feeds.get(dorkId);
    if (!f) {
      const pageSize = this.cfg.pageSize ?? 40;
      const cloud = this.cfg.cloud;
      const follow = cloud
        ? (feed: EventsFeed) =>
            followSession({
              cloud,
              token: this.cfg.token,
              credentials: this.cfg.credentials,
              fetch: this.cfg.fetch,
              backoff: this.cfg.retryDelay,
              dorkId,
              cursor: this.cursors.get(dorkId) ?? null,
              cached: { get: () => this.grants.get(dorkId), set: (g) => void this.grants.set(dorkId, g) },
              loadInitial: () => feed.loadInitial(),
              catchUp: () => feed.requestTail(),
              onEvents: (events, cursor) => {
                this.cursors.set(dorkId, cursor);
                feed.ingest(events);
              },
              onUnauthorized: this.qopts.onUnauthorized,
            })
        : undefined;
      f = new EventsFeed(this.api, dorkId, pageSize, this.qopts.onUnauthorized, this.qopts.retryDelay, this.cfg.olderPageSize ?? Math.max(pageSize, 150), follow);
      this.feeds.set(dorkId, f);
    }
    return f;
  }

  /** Builds (docs/builds.md), refreshed by the live stream. */
  builds() {
    return this.query<BuildView[]>("builds", () => this.api.listBuilds());
  }

  /** `null` when it does not exist. */
  build(id: string) {
    return this.query<BuildView | null>(`build:${id}`, async () => {
      try {
        return await this.api.getBuild(id);
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return null;
        throw e;
      }
    });
  }

  runs(buildId: string) {
    return this.query<RunView[]>(`runs:${buildId}`, async () => {
      try {
        return await this.api.listRuns(buildId);
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return [];
        throw e;
      }
    });
  }

  /** Automations (docs/automations.md), refreshed by the live stream. */
  automations() {
    return this.query<AutomationView[]>("automations", () => this.api.listAutomations());
  }

  /** `null` when it does not exist. */
  automation(id: string) {
    return this.query<AutomationView | null>(`automation:${id}`, async () => {
      try {
        return await this.api.getAutomation(id);
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return null;
        throw e;
      }
    });
  }

  automationRuns(id: string) {
    return this.query<AutomationRunView[]>(`automation-runs:${id}`, () => this.api.listAutomationRuns(id));
  }

  /** A run's redacted log from a byte offset (not cached: the caller tails it while the run is live). */
  runLog(buildId: string, runId: string, after = 0) {
    return this.api.runLog(buildId, runId, after);
  }

  // ---- writes: the API call, then an immediate refetch of what it changed (the live stream would do it too, a beat later) ----

  readonly actions = {
    createDork: async (input: CreateDorkInput) => {
      const r = await this.api.createDork(input);
      // A new session's transcript holds the first message only once its agent reads it (a cloud box starts first): show it meanwhile
      // (the transcript's own row replaces it).
      if (typeof input.message === "string" && input.message.trim()) this.events(r.id).show(input.message);
      this.invalidate("dorks");
      return r;
    },
    // Changes to a dork show at once (optimistic, taken back if the server refuses); the reads they touch are read again after.
    renameDork: async (id: string, title: string) => {
      await this.optimistic(
        this.dorkEdits(id, (d) => ({ ...d, title })),
        () => this.api.renameDork(id, title),
      );
    },
    setDorkFace: async (id: string, faceSeed: string) => {
      await this.optimistic(
        this.dorkEdits(id, (d) => ({ ...d, faceSeed })),
        () => this.api.setDorkFace(id, faceSeed),
      );
    },
    /** A team org: who the chat is shared with besides who started it (the whole list, as it should be now). */
    setDorkPeople: async (id: string, people: Person[]) => {
      await this.optimistic(
        this.dorkEdits(id, (d) => ({ ...d, people })),
        () => this.api.setDorkPeople(id, people),
      );
    },
    deleteDork: async (id: string) => {
      const gone = (rows: Dork[]) => rows.filter((d) => d.id !== id);
      await this.optimistic(
        [
          ["dorks:false", gone as Apply],
          ["dorks:true", gone as Apply],
        ],
        () => this.api.deleteDork(id),
        { refetch: [`dork:${id}`] },
      );
      this.forget(id);
    },
    markRead: async (id: string) => {
      await this.optimistic(
        this.dorkEdits(id, (d) => ({ ...d, unread: false })),
        () => this.api.markRead(id),
      );
    },
    archiveDork: async (id: string, archived: boolean) => {
      const row = this.cachedDork(id);
      const moved = row && { ...row, archived };
      const without = (rows: Dork[]) => rows.filter((d) => d.id !== id);
      // Into the list it moves to, in the server's order (newest activity first).
      const into = (rows: Dork[]) => (moved ? [...without(rows), moved].sort((a, b) => b.lastActivityAt - a.lastActivityAt) : rows);
      await this.optimistic(
        [
          ["dorks:false", (archived ? without : into) as Apply],
          ["dorks:true", (archived ? into : without) as Apply],
          [`dork:${id}`, ((d: Dork | null) => d && { ...d, archived }) as Apply],
        ],
        () => this.api.setArchived(id, archived),
      );
    },
    interrupt: async (id: string) => {
      await this.api.interrupt(id);
      this.invalidate(`dork:${id}`);
    },
    /** Makes a dork the reader's primary (docs/modes.md, "Primary dork"): the one home opens. */
    setPrimaryDork: async (id: string) => {
      const mark = (rows: Dork[]) => rows.map((d) => (d.primary === (d.id === id) ? d : { ...d, primary: d.id === id }));
      await this.optimistic([["dorks:false", mark as Apply]], () => this.api.setPrimaryDork(id), { refetch: [`dork:${id}`] });
    },
    /** Switches the session's mode (docs/modes.md); an awake agent restarts with it once its turn ends. */
    setMode: async (id: string, mode: DorkMode) => {
      await this.optimistic(
        this.dorkEdits(id, (d) => ({ ...d, mode })),
        () => this.api.setMode(id, mode),
      );
    },
    /**
     * The session's model and effort; its next turn runs on them. Another `provider` moves a dork to that runtime: a fresh session there,
     * briefed with a handoff, from its next message (`switchPending` until then).
     */
    chooseModel: async (id: string, model: string | null, effort: string | null, fast = false, provider?: Provider) => {
      const chosen = (d: Dork): Dork => {
        const next = { ...d, model: model ?? undefined, effort: effort ?? undefined, fast };
        if (!provider || provider === d.provider) return next;
        // A new runtime: the old agent's confirmed model, list and Codex pair are not this one's.
        const { codexModel: _, ...rest } = next;
        return {
          ...rest,
          provider,
          agentModel: undefined,
          agentEffort: undefined,
          modelChoices: undefined,
          switchPending: true,
          ...(provider === "codex" && model ? { codexModel: { model, effort: effort ?? "high" } } : {}),
        };
      };
      await this.optimistic([[`dork:${id}`, ((d: Dork | null) => d && chosen(d)) as Apply]], () => this.api.chooseModel(id, model, effort, fast, provider));
    },
    /** A fresh live-view URL of the dork's computer, absolute (the simulator answers with a path on the server). Minted per view. */
    desktopUrl: async (id: string, opts: DesktopOptions) => {
      const { url } = await this.api.desktopUrl(id, opts);
      return new URL(url, `${this.cfg.baseUrl.replace(/\/+$/, "")}/`).toString();
    },
    /** A new debug ID for the chat (docs/debugging.md): pasted into another chat, its agent may read this one, read-only, for 24 hours. */
    debugId: (id: string) => this.api.debugId(id),
    /** Tells Dorks Cloud this client shows the dork's chat now (send it again every 20 s) or left it, so its turns are not pushed meanwhile. */
    viewing: (id: string, viewing: boolean) => this.api.viewing(id, this.clientId, viewing),
    /** Uploads an image for the message being written; resolves with its id. */
    uploadImage: async (image: Blob) => (await this.api.uploadImage(image)).id,
    /** The session's files matching `q`, best first (the composer's `@` menu). */
    /** Lists the sandbox's checkouts and their files again. */
    refreshWorkspace: (id: string) => this.invalidate(`workspace:${id}`),
    refreshWorkingChanges: (id: string) => this.queries.get(`workspace:${id}:#changes`)?.invalidate(),
    readWorkspaceFile: (id: string, root: string, path: string) => this.api.readWorkspaceFile(id, root, path),
    sideChats: (id: string) => this.api.sideChats(id),
    sideChat: (id: string, chatId: string) => this.api.sideChat(id, chatId),
    sendSideChat: (id: string, chatId: string, requestId: string, text: string) => this.api.sendSideChat(id, chatId, requestId, text),
    stopSideChat: (id: string, chatId: string) => this.api.stopSideChat(id, chatId),
    openWorkspaceFile: (id: string, path: string) => this.api.openWorkspaceFile(id, path),
    readArtifact: (id: string, artifactId: string) => this.api.readArtifact(id, artifactId),
    /** A link card, read once per URL for this client (every card of a link in the chat shares it); a failed read is tried again next time. */
    linkCard: (url: string) => {
      let card = this.linkCards.get(url);
      if (!card) {
        card = this.api.linkCard(url).catch((e: unknown) => {
          this.linkCards.delete(url);
          throw e;
        });
        this.linkCards.set(url, card);
      }
      return card;
    },
    writeWorkspaceFile: async (id: string, root: string, path: string, contents: string, sha?: string) => {
      try {
        return await this.api.writeWorkspaceFile(id, root, path, contents, sha);
      } finally {
        this.invalidate(`workspace:${id}`); // its git status changed
      }
    },
    searchFiles: async (id: string, q: string) => (await this.api.searchFiles(id, q)).files,
    /** Messages across the workspace's chats that match `q`, newest first (cloud workspaces; a server without search answers 404). */
    searchMessages: async (q: string, limit?: number) => (await this.api.searchMessages(q, limit)).messages,
    /** Where a shared screenshot (`dorks-image:<id>` in a message) loads from. The id is the capability: no token in the URL. */
    /** `width`: a smaller copy for showing it small (the server snaps it to a size it keeps; an older server sends the original). */
    imageUrl: (imageId: string, width?: number) => `${(this.cfg.imageBaseUrl ?? this.cfg.baseUrl).replace(/\/+$/, "")}/images/${encodeURIComponent(imageId)}${width ? `?w=${width}` : ""}`,
    chooseCodexModel: async (id: string, model: string, effort: string) => {
      await this.api.chooseCodexModel(id, model, effort);
      this.invalidate(`dork:${id}`);
    },
    /** Sends with an optimistic row; see EventsFeed.send. While the agent works the message steers its current turn. */
    sendMessage: (id: string, text: string) => this.events(id).send(text),
    /** Queues a message for when the agent's current turn ends (sent at once when none is running). Resolves whether it was queued. */
    queueMessage: async (id: string, text: string) => {
      // After the messages this client is still sending: one that reached the server first would find the session idle and go now,
      // ahead of them.
      await this.feeds.get(id)?.flushed();
      const r = await this.api.queueMessage(id, text);
      this.invalidate(`dork:${id}`);
      if (!r.queued) this.events(id).requestTail();
      return r.queued;
    },
    /** Takes a message out of the queue; `send` sends it now instead: a running turn stops and the message goes out next. */
    takeQueued: async (id: string, queuedId: string, send: boolean) => {
      try {
        await (send ? this.api.sendQueued(id, queuedId) : this.api.removeQueued(id, queuedId));
        return true;
      } catch (e) {
        // Older servers report a queue item released between rendering and clicking as a 404.
        if (!(e instanceof ApiError && e.status === 404 && e.code === "not_found" && /^that message is no longer queued\.?$/i.test(e.message))) throw e;
        return false;
      } finally {
        this.invalidate(`dork:${id}`);
        if (send) this.events(id).requestTail();
      }
    },
    /** Puts the queue in this order (the composer's drag handle). */
    reorderQueue: async (id: string, ids: string[]) => {
      await this.api.reorderQueue(id, ids);
      this.invalidate(`dork:${id}`);
    },
    addComment: async (id: string, input: NewComment) => {
      const r = await this.api.addComment(id, input);
      this.invalidate(`comments:${id}`);
      return r.id;
    },
    replyComment: async (id: string, commentId: string, body: string) => {
      await this.api.replyComment(id, commentId, body);
      this.invalidate(`comments:${id}`);
    },
    /** Edits the owner's own comment, or resolves / reopens a thread (its first comment). */
    changeComment: async (id: string, commentId: string, change: { body?: string; resolved?: boolean }) => {
      await this.api.changeComment(id, commentId, change);
      this.invalidate(`comments:${id}`);
    },
    deleteComment: async (id: string, commentId: string) => {
      await this.api.deleteComment(id, commentId);
      this.invalidate(`comments:${id}`);
    },
    subscribe: async (id: string, pr: PrRefInput) => {
      await this.api.subscribe(id, pr);
      this.invalidate(`subs:${id}`);
    },
    unsubscribe: async (id: string, pr: PrRefInput) => {
      await this.api.unsubscribe(id, pr);
      this.invalidate(`subs:${id}`);
    },
    resumeSubscription: async (id: string, pr: PrRefInput) => {
      await this.api.resumeSubscription(id, pr);
      this.invalidate(`subs:${id}`);
    },
    /** Reads the pull request at `url` from GitHub again; without `url`, every one of the session's. */
    refreshPullRequest: (id: string, url?: string) => this.invalidate(url ? `pr:${id}:${url}` : `pr:${id}`),
    /**
     * Merges, and once GitHub says it merged shows the PR merged in its panel and on the session's row (GitHub's own read of it
     * lags). Not before: the confirm button spins while GitHub merges, so a click does not read as merged before anything happened.
     * A refusal, or a merge that only joined a merge queue, changes nothing shown.
     */
    mergePullRequest: async (id: string, method: MergeMethod, sha?: string, url?: string) => {
      const prKey = url ? `pr:${id}:${url}` : `pr:${id}`;
      const prUrl = url ?? (this.queries.get(prKey)?.data as PullRequestView | null | undefined)?.url;
      const merged = (pr: PullRequestView | null) => pr && { ...pr, state: "merged" as const, mergedAt: Date.now(), mergeable: null };
      const rowMerged = (d: Dork): Dork => ({
        ...d,
        prState: !prUrl || d.prUrl === prUrl ? "merged" : d.prState,
        prs: d.prs?.map((p) => (p.url === prUrl ? { ...p, state: "merged" as const, conflict: undefined } : p)),
      });
      // The row's PR state is the poller's, which looks right after the merge: shown merged until it has seen it.
      const recorded = (d: Dork) => (d.prs?.find((p) => p.url === prUrl)?.state ?? d.prState) !== "open";
      const refetch = [`pr:${id}`, `subs:${id}`];
      const r = await this.api.mergePullRequest(id, method, sha, url).catch((e: unknown) => {
        for (const key of refetch) this.invalidate(key);
        throw e;
      });
      if (!r.merged) {
        for (const key of refetch) this.invalidate(key);
        return r;
      }
      return this.optimistic([[prKey, merged as Apply], ...this.dorkEdits(id, rowMerged, recorded)], async () => r, { refetch });
    },
    markPullRequestReady: async (id: string, url?: string) => {
      try {
        await this.api.markPullRequestReady(id, url);
      } finally {
        this.invalidate(`pr:${id}`);
        this.invalidate(`subs:${id}`);
      }
    },
    updatePullRequestBranch: async (id: string, sha?: string, url?: string) => {
      try {
        await this.api.updatePullRequestBranch(id, sha, url);
      } finally {
        this.invalidate(`pr:${id}`);
      }
    },
    /** `account: "personal"`: the reader's own subscriptions (their personal workspace's), from a team on the Worker. */
    updateSettings: async (patch: SettingsPatch, account?: AccountScope) => {
      await this.api.updateSettings(patch, account);
      this.invalidate("settings");
    },
    /** A team on the Worker: which subscription the reader's sessions use for Claude Code and Codex. */
    setAgentAccounts: async (use: Partial<AgentAccounts["use"]>) => {
      await this.api.setAgentAccounts(use);
      this.invalidate("settings");
      this.invalidate("usage");
    },
    /** Reads the GitHub CLI and GitHub again (after `gh auth refresh`, or granting it an organization) and refreshes `githubRepos()`. */
    refreshGithub: async () => {
      await this.api.getGithubRepos(true);
      this.invalidate("github-repos");
      this.invalidate("github-connection");
      this.invalidate("settings");
      this.invalidate("pr");
    },
    /** A cloud org: GitHub's page to install the Dorks Agents app (or add repositories to it); its round trip ends at `returnTo`. */
    githubInstallUrl: async (returnTo: string) => (await this.api.githubInstallUrl(returnTo)).url,
    githubAuthorizeUrl: async (returnTo: string) => (await this.api.githubAuthorizeUrl(returnTo)).url,
    /**
     * Finishes a GitHub authorization GitHub sent back to the app (the member's own account, or an install, which authorizes the
     * installer too): the login their sessions now use, and the installation's account for an install.
     */
    finishGithubAuthorization: async (code: string, state: string) => {
      const result = await this.api.finishGithubAuthorization(code, state);
      this.invalidate("github-connection");
      this.invalidate("github-repos");
      this.invalidate("settings");
      return result;
    },
    cancelDevinSignIn: (account?: AccountScope) => this.api.cancelDevinSignIn(account),
    signInDevin: async (account?: AccountScope) => ({ state: "signing_in" as const, remote: true, ...(await this.api.signInDevin(account)) }),
    finishDevinSignIn: async (url: string, account?: AccountScope) => {
      await this.api.finishDevinSignIn(url, account);
      this.invalidate("settings");
    },
    /** Starts Antigravity's Google sign-in (dorks-cloud src/runtime/antigravity.ts); resolves with its state, including Google's link. */
    signInAntigravity: async (account?: AccountScope) => {
      try {
        return (await this.api.signInAntigravity(account)).antigravitySignIn;
      } finally {
        this.invalidate("settings");
      }
    },
    /** For a browser on another computer: the address the Google sign-in ended on, finished on the server's computer. */
    finishAntigravitySignIn: async (url: string, account?: AccountScope) => {
      try {
        return (await this.api.finishAntigravitySignIn(url, account)).antigravitySignIn;
      } finally {
        this.invalidate("settings");
      }
    },
    /**
     * Starts Codex's ChatGPT sign-in (dorks-cloud src/runtime/codex.ts); resolves with its state, including OpenAI's link. `device`: a link and
     * a one-time code, for a browser that is not on the server's computer.
     */
    signInCodex: async (opts: { device?: boolean } = {}, account?: AccountScope) => {
      try {
        return (await this.api.signInCodex(opts, account)).codexSignIn;
      } finally {
        this.invalidate("settings");
      }
    },
    /** For a browser on another computer: the address the ChatGPT sign-in ended on, finished on the server's computer. */
    finishCodexSignIn: async (url: string, account?: AccountScope) => {
      try {
        return (await this.api.finishCodexSignIn(url, account)).codexSignIn;
      } finally {
        this.invalidate("settings");
      }
    },
    /** Connects Namespace or Run Cloud from the reader's own Mac: the credential is made and saved there, never through this app. */
    startConnect: (provider: ConnectProvider, region?: string) => this.api.startConnect(provider, region),
    /** How a connect flow is going; the settings are refetched once it is done. */
    connectFlow: async (id: string) => {
      const flow = await this.api.connectFlow(id);
      if (flow.status === "done") this.invalidate("settings");
      return flow;
    },
    /** Drops Dorks' ChatGPT sign-in for Codex. */
    signOutCodex: async (account?: AccountScope) => {
      try {
        await this.api.signOutCodex(account);
      } finally {
        this.invalidate("settings");
      }
    },
    /** Starts Sign in with Boat (dorks-cloud src/runtime/boatAuth.ts); resolves with its state, including the browser link to open. */
    signInBoat: async () => {
      try {
        return (await this.api.signInBoat()).boatSignIn;
      } finally {
        this.invalidate("settings");
      }
    },
    /** Disconnects a Dorks Teams org's Sign in with Boat. */
    signOutBoat: async () => {
      try {
        await this.api.signOutBoat();
      } finally {
        this.invalidate("settings");
      }
    },
    /** Starts "Prepare Boat". Resolves with the status right after it started; follow progress with `snapshot()` / `useSnapshot()`. */
    buildSnapshot: async (force = false) => {
      try {
        return await this.api.buildSnapshot(force);
      } finally {
        this.invalidate("snapshot");
        this.invalidate("settings");
      }
    },
    setSecret: async (name: string, value: string) => {
      await this.api.setSecret(name, value);
      this.invalidate("secrets");
    },
    deleteSecret: async (name: string) => {
      await this.api.deleteSecret(name);
      this.invalidate("secrets");
    },
    putMcpServer: async (name: string, input: McpServerInput) => {
      const r = await this.api.putMcpServer(name, input);
      this.invalidate("mcp-servers");
      return r;
    },
    mcpSignIn: (name: string) => this.api.mcpSignIn(name),
    mcpSignOut: async (name: string) => {
      await this.api.mcpSignOut(name);
      this.invalidate("mcp-servers");
    },
    /** The owner's answer to an agent's request to use this computer. The transcript shows the outcome. */
    /** The owner's answer to an agent's secure-input request. The transcript shows the outcome, never the values. */
    answerInput: async (dorkId: string, requestId: string, a: InputAnswer) => {
      const r = await this.api.answerInput(dorkId, requestId, a);
      if ("save" in a && a.save) this.invalidate("vault");
      return r;
    },
    /** Allow or Deny on an agent's vault card. The transcript shows the outcome, never a value. */
    decideVault: async (dorkId: string, requestId: string, a: VaultAnswer) => {
      const r = await this.api.decideVault(dorkId, requestId, a);
      this.invalidate("vault");
      return r;
    },
    createVaultItem: async (item: VaultItemInput) => {
      const r = await this.api.createVaultItem(item);
      this.invalidate("vault");
      return r;
    },
    updateVaultItem: async (itemId: string, patch: VaultItemPatch) => {
      const r = await this.api.updateVaultItem(itemId, patch);
      this.invalidate("vault");
      return r;
    },
    deleteVaultItem: async (itemId: string) => {
      await this.api.deleteVaultItem(itemId);
      this.invalidate("vault");
    },
    saveRoster: async (roster: Roster) => {
      const r = await this.api.saveRoster(roster);
      this.invalidate("roster");
      return r;
    },
    resetRoster: async () => {
      const r = await this.api.resetRoster();
      this.invalidate("roster");
      return r;
    },
    /** The member's own speech-to-text key for dictation ("" disconnects); Settings then says whether one is saved. */
    setDictationKey: async (key: string) => {
      await this.api.setDictationKey(key);
      this.invalidate("settings");
    },
    /** What one recording runs on: the provider's short-lived token, never the key. */
    startDictation: (languages: readonly string[]) => this.api.startDictation(languages),
    /** Reports the end of a recording on the plan, which the server logs. A report that fails is nobody's problem to see. */
    endDictation: (seconds: number) =>
      this.api.endDictation(seconds).then(
        () => {},
        () => {},
      ),
    /** How long a member's dorks wait before marking a quiet worker done, in hours (0: never), for all their dorks. */
    setAutoResolve: async (hours: number) => {
      const r = await this.api.saveMemberSettings({ autoResolveHours: hours });
      this.invalidate("member-settings");
      return r;
    },
    /** The owner's answer to an agent's request to merge. The transcript shows the outcome. */
    /** Merge or Not now on a merge card. Either way the PR's live record is read again: the card, the panel and the row follow it. */
    decideMerge: async (dorkId: string, requestId: string, a: MergeAnswer) => {
      try {
        return await this.api.decideMerge(dorkId, requestId, a);
      } finally {
        if (a.merge) {
          this.invalidate(`pr:${dorkId}`);
          this.invalidate(`subs:${dorkId}`);
        }
      }
    },
    /** The owner's answer to a dork's request to change its own setup. The transcript shows the outcome; its Details the change. */
    decideApproval: async (dorkId: string, requestId: string, a: ApprovalAnswer) => this.api.decideApproval(dorkId, requestId, a),
    decideLocal: async (dorkId: string, requestId: string, d: LocalDecision) => {
      await this.api.decideLocal(dorkId, requestId, d);
      this.invalidate("local-access");
      this.invalidate("settings"); // Always allow is a setting
    },
    setLocalAccess: async (enabled: boolean) => {
      await this.api.setLocalAccess(enabled);
      this.invalidate("local-access");
      this.invalidate("settings"); // turning it off also turns Always allow off
    },
    cloudStartSignIn: () => this.api.cloudStartSignIn(),
    /** The `dorks://auth` link's code and state: signs this server in, then everything cloud is read again. */
    cloudFinishSignIn: async (code: string, state: string) => {
      const s = await this.api.cloudFinishSignIn(code, state);
      this.invalidate("cloud");
      return s;
    },
    /** A new team owned by the account; resolves with it once the places list has it. */
    cloudCreateOrg: async (name: string) => {
      const org = await this.api.cloudCreateOrg(name);
      this.invalidate("cloud:places");
      return org;
    },
    /** A team action (invite, change a role, remove, leave, rename, delete, answer an invitation); everything cloud is read again after. */
    cloudOrgAction: async (action: CloudOrgAction, body: Record<string, unknown>) => {
      try {
        return await this.api.cloudOrgAction(action, body);
      } finally {
        this.invalidate("cloud");
      }
    },
    cloudInvitation: (id: string) => this.api.cloudInvitation(id),
    cloudSignOut: async () => {
      await this.api.cloudSignOut();
      this.invalidate("cloud");
    },
    /** Profile edits (Settings › Account); everything cloud is read again after, so the switcher and attribution follow. */
    cloudRename: (name: string) => this.cloudThen(() => this.api.cloudRename(name)),
    cloudSetAvatar: (image: Blob) => this.cloudThen(() => this.api.cloudSetAvatar(image)),
    cloudRemoveAvatar: () => this.cloudThen(() => this.api.cloudRemoveAvatar()),
    cloudSignOutSession: (id: string) => this.cloudThen(() => this.api.cloudSignOutSession(id)),
    cloudSignOutOthers: () => this.cloudThen(() => this.api.cloudSignOutOthers()),
    cloudSetOrgLogo: (orgId: string, image: Blob | null) => this.cloudThen(() => this.api.cloudSetOrgLogo(orgId, image)),
    deleteMcpServer: async (name: string) => {
      await this.api.deleteMcpServer(name);
      this.invalidate("mcp-servers");
    },
    resolveSkills: (source: string) => this.api.resolveSkills(source),
    installSkills: async (source: string, skills: string[]) => {
      const r = await this.api.installSkills(source, skills);
      this.invalidate("skills");
      return r;
    },
    updateSkill: async (name: string) => {
      const r = await this.api.updateSkill(name);
      this.invalidate("skills");
      return r;
    },
    deleteSkill: async (name: string) => {
      await this.api.deleteSkill(name);
      this.invalidate("skills");
    },
    createBuild: async (input: BuildInput & { name: string }) => {
      const r = await this.api.createBuild(input);
      this.invalidate("builds");
      return r;
    },
    updateBuild: async (id: string, patch: BuildInput) => {
      await this.api.updateBuild(id, patch);
      this.invalidateBuild(id);
    },
    deleteBuild: async (id: string) => {
      await this.api.deleteBuild(id);
      this.invalidateBuild(id);
      this.invalidate("settings");
    },
    setDefaultBuild: async (id: string, isDefault: boolean) => {
      await this.api.setDefaultBuild(id, isDefault);
      this.invalidateBuild(id);
      this.invalidate("settings");
    },
    setBuildVar: async (id: string, name: string, input: BuildVarInput) => {
      await this.api.setBuildVar(id, name, input);
      this.invalidateBuild(id);
    },
    deleteBuildVar: async (id: string, name: string) => {
      await this.api.deleteBuildVar(id, name);
      this.invalidateBuild(id);
    },
    startRun: async (id: string, kind: "image" | "trial") => {
      const r = await this.api.startRun(id, kind);
      this.invalidateBuild(id);
      return r;
    },
    cancelRun: async (id: string, runId: string) => {
      await this.api.cancelRun(id, runId);
      this.invalidateBuild(id);
    },
    approveDraft: async (id: string, draftId: string, reviewed: number, run = true) => {
      const r = await this.api.approveDraft(id, draftId, reviewed, run);
      this.invalidateBuild(id);
      return r;
    },
    rejectDraft: async (id: string, draftId: string, reason?: string) => {
      await this.api.rejectDraft(id, draftId, reason);
      this.invalidateBuild(id);
    },
    createAutomation: async (input: AutomationInput & AutomationTarget) => {
      const r = await this.api.createAutomation(input);
      this.invalidateAutomations();
      return r;
    },
    updateAutomation: async (id: string, patch: Partial<AutomationInput & AutomationTarget>) => {
      await this.api.updateAutomation(id, patch);
      this.invalidateAutomations();
    },
    deleteAutomation: async (id: string) => {
      await this.api.deleteAutomation(id);
      this.invalidateAutomations();
    },
    decideRoutine: async (id: string, add: boolean) => {
      await this.api.decideRoutine(id, add);
      this.invalidateAutomations();
    },
    runAutomation: async (id: string) => {
      const r = await this.api.runAutomation(id);
      this.invalidateAutomations();
      this.invalidate("dorks");
      return r;
    },
  };

  private invalidateAutomations() {
    this.invalidate("automations");
    this.invalidate("automation");
    this.invalidate("automation-runs");
  }

  private invalidateBuild(id: string) {
    this.invalidate("builds");
    this.invalidate(`build:${id}`);
    this.invalidate(`runs:${id}`);
  }
}

export function createClient(config: ClientConfig): DorksClient {
  return new DorksClient(config);
}

import type { Roster, RosterView } from "@dorks/shared/roster";
import {
  DICTATION_PROVIDERS,
  appError,
  decodeCloudOrg,
  decodeCloudOrgs,
  type AppError,
  type LinkCard,
  type QuestionSubmission,
  type AppErrorCode,
  type AutomationInput,
  type AutomationRunView,
  type AutomationTarget,
  type AutomationView,
  type CommentAnchor,
  type CommentView,
  type DorkMode,
  type DorkProperties,
  type McpOAuthState,
  type McpServerInput,
  type McpServerView,
  type MergeMethod,
  type PullRequestView,
  type SkillResolution,
  type SkillView,
  type SubscriptionView,
  type OpenedFile,
  type WorkspaceFile,
  type WorkspaceRoot,
  type WorkspaceTree,
  type WorkingChanges,
  type SideChatSummary,
  type SideChatView,
  type VaultItemView,
  type MessageContext,
} from "@dorks/shared";
import type {
  AccountScope,
  BrainArtifact,
  AgentAccounts,
  AntigravitySignIn,
  ConnectFlow,
  ConnectProvider,
  CodexSignIn,
  BoatSignIn,
  BuildInput,
  BuildVarInput,
  BuildView,
  CreateDorkInput,
  Dork,
  EventsPage,
  Me,
  MessageHit,
  Person,
  PrRefInput,
  RunLog,
  RunView,
  Settings,
  LocalAccess,
  LocalDecision,
  PhoneStatus,
  CloudOrg,
  CloudOrgAction,
  CloudOrgDetail,
  CloudInvitation,
  CloudPlaces,
  CloudEntitlements,
  CloudStatus,
  CloudAccount,
  CloudUser,
  InputAnswer,
  ApprovalAnswer,
  VaultAnswer,
  VaultItemInput,
  VaultItemPatch,
  SettingsPatch,
  SnapshotStatus,
  Usage,
  GithubConnection,
  GithubRepos,
  SentryProjects,
  VerificationNeonProject,
  VerificationStrategy,
  VerificationView,
  BuildProductionView,
  MemberSettings,
  DictationGrant,
  DorkMachine,
  Provider,
} from "./types.ts";

/** A new comment thread on a running preview: where it points and the preview's port. */
export interface NewComment {
  body: string;
  anchor: CommentAnchor;
  /** The preview's port; none for a comment on an image. */
  port?: number;
}

/**
 * Thrown for every failed call. `data` is the typed AppError, so `toAppError(e)` from @dorks/shared reads it unchanged
 * (the way errors have always been read), and `message` is always safe to show.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly data: AppError;
  constructor(status: number, data: AppError) {
    super(data.message);
    this.name = "ApiError";
    this.status = status;
    this.data = data;
  }
  get code(): AppErrorCode {
    return this.data.code;
  }
}

const NETWORK: AppError = { code: "failed", message: "Cannot reach the dorks server. Is it running?" };
const TIMED_OUT: AppError = { code: "timeout", message: "The server took too long to answer." };

/**
 * How long a read (GET) may take, answer included, before it is given up as failed and retried. Without it, a request that never
 * answers (a socket a sleeping laptop left half-open, a stalled relay) froze whatever waited on it: a read in flight holds back every
 * refresh of the same data. The server bounds its own slowest reads (a sandbox's files, GitHub) at 20 s. Writes are never cut short:
 * one may still land after the app gave up on it.
 */
export const READ_TIMEOUT_MS = 30_000;

function errorFromStatus(status: number): AppError {
  if (status === 401) return { code: "forbidden", message: "The owner token was rejected." };
  if (status === 404) return { code: "not_found", message: "Not found." };
  return { code: "failed", message: `Request failed (${status}).` };
}

export interface ApiConfig {
  /** Origin of the UI listener, e.g. `http://127.0.0.1:4747`, or the Dorks Cloud API origin in direct-cloud mode. */
  baseUrl: string;
  /** Owner bearer token (omitted when authenticating with the browser's session cookie). */
  token?: string;
  /** Fetch credentials mode (e.g. `"include"` when talking directly to `api.dorks.build` from `dorks.build`). */
  credentials?: RequestCredentials;
  /** When true, `baseUrl` is the Dorks Cloud API origin (`https://api.dorks.build`) rather than the local companion. */
  directCloud?: boolean;
  fetch?: typeof fetch;
  /** See `READ_TIMEOUT_MS`. */
  readTimeoutMs?: number;
  /**
   * What goes with each message the user sends (packages/shared messageContext.ts). Default `deviceContext`: this runtime's time zone
   * and locale. The iPhone thread adds the phone's coarse location when its owner shares it (apps/web phone/location.ts).
   */
  messageContext?: () => MessageContext | undefined;
}

/** The time zone and locale this runtime reports, sent with every message; undefined where it reports neither. */
export function deviceContext(): MessageContext | undefined {
  try {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const locale = (globalThis as { navigator?: { language?: string } }).navigator?.language || Intl.DateTimeFormat().resolvedOptions().locale;
    const ctx = { ...(timeZone ? { timeZone } : {}), ...(locale ? { locale } : {}) };
    return Object.keys(ctx).length ? ctx : undefined;
  } catch {
    return undefined;
  }
}

export type Api = ReturnType<typeof createApi>;

export function createApi(config: ApiConfig) {
  const base = config.baseUrl.replace(/\/+$/, "");
  const doFetch = config.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));

  function buildInit(method: string, body: unknown, signal?: AbortSignal): RequestInit {
    const headers: Record<string, string> = {};
    if (config.token) headers.authorization = `Bearer ${config.token}`;
    if (body instanceof Blob) headers["content-type"] = body.type || "application/octet-stream";
    else if (body !== undefined) headers["content-type"] = "application/json";
    return {
      method,
      ...(config.credentials ? { credentials: config.credentials } : {}),
      headers,
      body: body instanceof Blob ? body : body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    };
  }

  async function request<T>(method: string, path: string, body?: unknown, query?: Record<string, string | number | boolean | undefined>): Promise<T> {
    const qs = query
      ? Object.entries(query)
          .filter(([, v]) => v !== undefined)
          .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
          .join("&")
      : "";
    const abort = method === "GET" ? new AbortController() : undefined;
    const timer = abort && setTimeout(() => abort.abort(), config.readTimeoutMs ?? READ_TIMEOUT_MS);
    let res: Response;
    let text: string;
    try {
      res = await doFetch(`${base}${path}${qs ? `?${qs}` : ""}`, buildInit(method, body, abort?.signal));
      text = await res.text();
    } catch {
      throw new ApiError(0, abort?.signal.aborted ? TIMED_OUT : NETWORK);
    } finally {
      clearTimeout(timer);
    }
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = undefined;
    }
    if (!res.ok) {
      const parsed = appError.safeParse((json as { error?: unknown } | undefined)?.error);
      throw new ApiError(res.status, parsed.success ? parsed.data : errorFromStatus(res.status));
    }
    return json as T;
  }

  const enc = encodeURIComponent;
  const dork = (id: string) => `/api/dorks/${enc(id)}`;
  /** A message's body: its text and, when there is any, its device context. */
  const message = (text: string) => {
    const context = (config.messageContext ?? deviceContext)();
    return { text, ...(context ? { context } : {}) };
  };

  return {
    /** The one unauthenticated endpoint; use it to tell "server down" from "bad token". */
    async health(): Promise<boolean> {
      try {
        return (await doFetch(`${base}/api/health`)).ok;
      } catch {
        return false;
      }
    },
    listDorks: (archived = false) => request<Dork[]>("GET", "/api/dorks", undefined, { archived: archived ? true : undefined }),
    getDork: (id: string) => request<Dork>("GET", dork(id)),
    createDork: (input: CreateDorkInput) => request<{ id: string; /** The Claude model stored on it; absent: the agent's default. */ model?: string }>("POST", "/api/dorks", input),
    renameDork: (id: string, title: string) => request<object>("PATCH", dork(id), { title }),
    /** A dork's face: the seed it is drawn from (`faceSeed`). */
    setDorkFace: (id: string, faceSeed: string) => request<object>("PATCH", dork(id), { faceSeed }),
    setDorkPeople: (id: string, people: Person[]) => request<object>("PATCH", dork(id), { people }),
    deleteDork: (id: string) => request<object>("DELETE", dork(id)),
    /** `cid`: the client's id for the message; a retry with the same one is sent once, and the transcript's echo carries it. */
    sendMessage: (id: string, text: string, cid?: string) => request<object>("POST", `${dork(id)}/messages`, { ...message(text), ...(cid ? { cid } : {}) }),
    answerQuestion: (id: string, questionResponse: QuestionSubmission) => request<object>("POST", `${dork(id)}/messages`, { questionResponse }),
    /** Queues a message for when the current turn ends; sent at once (`queued: false`) when no turn is running. */
    queueMessage: (id: string, text: string) => request<{ queued: boolean }>("POST", `${dork(id)}/queue`, message(text)),
    /** Puts the queue in this order (ids of queued messages); see PUT /api/dorks/:id/queue. */
    reorderQueue: (id: string, ids: string[]) => request<object>("PUT", `${dork(id)}/queue`, { ids }),
    removeQueued: (id: string, queuedId: string) => request<object>("DELETE", `${dork(id)}/queue/${enc(queuedId)}`),
    sendQueued: (id: string, queuedId: string) => request<object>("POST", `${dork(id)}/queue/${enc(queuedId)}/send`),
    interrupt: (id: string) => request<object>("POST", `${dork(id)}/interrupt`),
    /** A fresh live-view URL of the dork's computer; a bearer credential, so never cache or log it. */
    /** Uploads an image to attach to a message; the message names it as `![name](dorks-image:<id>)`. */
    uploadImage: (image: Blob) => request<{ id: string }>("POST", "/api/images", image),
    /** A file a dork shared (`dorks-file:<id>/…` in a message), its bytes. No read timeout: a large file on a slow line takes a while. */
    downloadFile: async (id: string): Promise<Blob> => {
      const res = await doFetch(`${base}/api/files/${enc(id)}`, buildInit("GET", undefined)).catch(() => {
        throw new ApiError(0, NETWORK);
      });
      if (!res.ok) throw new ApiError(res.status, errorFromStatus(res.status));
      return res.blob();
    },
    /** The Mac app only: its companion saves the shared file to Downloads and shows it in Finder. */
    saveFile: (id: string, name: string) => request<{ path: string }>("POST", `/api/files/${enc(id)}/save`, { name }),
    desktopUrl: (id: string, opts: DesktopOptions) => request<{ url: string }>("POST", `${dork(id)}/desktop`, opts),
    /** The owner read the chat: it stops showing as unread on every device. */
    markRead: (id: string) => request<object>("POST", `${dork(id)}/read`),
    /** This client shows the dork's chat (`viewing`) or left it: a dork's turn is not pushed to a phone while its chat is open (Dorks Cloud). */
    viewing: (id: string, clientId: string, viewing: boolean) => request<object>("POST", `${dork(id)}/viewing`, { clientId, viewing }),
    debugId: (id: string) => request<{ debugId: string; expiresAt: number }>("POST", `${dork(id)}/debug-id`),
    /** Who this client is to the server (docs/cloud.md). */
    me: () => request<Me>("GET", "/api/me"),
    setArchived: (id: string, archived: boolean) => request<object>("POST", `${dork(id)}/archive`, { archived }),
    /** Claude: `model` null for the agent's default, `effort` null for the model's default, `fast` for fast mode. */
    setPrimaryDork: (id: string) => request<object>("POST", `${dork(id)}/primary`),
    setMode: (id: string, mode: DorkMode) => request<object>("POST", `${dork(id)}/mode`, { mode }),
    chooseModel: (id: string, model: string | null, effort: string | null, fast = false, provider?: Provider) =>
      request<object>("POST", `${dork(id)}/model`, { model, effort, fast, ...(provider ? { provider } : {}) }),
    chooseCodexModel: (id: string, model: string, effort: string) => request<object>("POST", `${dork(id)}/codex-model`, { model, effort }),
    /** Newest first with `before` (or neither); ascending with `after` (everything with seq > after). */
    events: (id: string, q: { before?: number; after?: number; limit?: number } = {}) => request<EventsPage>("GET", `${dork(id)}/events`, undefined, q),
    /** The chat's Properties menu: where its agent works and the tools it is given. */
    dorkProperties: (id: string) => request<DorkProperties>("GET", `${dork(id)}/properties`),
    listSubscriptions: (id: string) => request<SubscriptionView[]>("GET", `${dork(id)}/subscriptions`),
    subscribe: (id: string, pr: PrRefInput) => request<object>("POST", `${dork(id)}/subscriptions`, pr),
    unsubscribe: (id: string, pr: PrRefInput) => request<object>("DELETE", `${dork(id)}/subscriptions`, pr),
    resumeSubscription: (id: string, pr: PrRefInput) => request<object>("POST", `${dork(id)}/subscriptions/resume`, pr),
    /** The session's files that match `q`, best first, for the composer's `@` menu; `listed` is false until its box has listed them. */
    /** The Files tab: the git checkouts in the session's sandbox (409 `sleeping` while it is asleep). */
    sideChats: (id: string) => request<SideChatSummary[]>("GET", `${dork(id)}/side-chats`),
    sideChat: (id: string, chatId: string) => request<SideChatView>("GET", `${dork(id)}/side-chats/${enc(chatId)}`),
    sendSideChat: (id: string, chatId: string, requestId: string, text: string) => request<SideChatView>("POST", `${dork(id)}/side-chats/${enc(chatId)}`, { requestId, text }),
    stopSideChat: (id: string, chatId: string) => request<Record<string, never>>("POST", `${dork(id)}/side-chats/${enc(chatId)}/stop`, {}),
    workspaceRoots: (id: string) => request<{ roots: WorkspaceRoot[] }>("GET", `${dork(id)}/workspace`),
    workspaceTree: (id: string, root: string) => request<WorkspaceTree>("GET", `${dork(id)}/workspace/tree`, undefined, { root }),
    /** The Changes tab before a pull request: the session's checkout against its fork point, uncommitted edits included. */
    workingChanges: (id: string) => request<WorkingChanges>("GET", `${dork(id)}/workspace/changes`),
    readWorkspaceFile: (id: string, root: string, path: string) => request<WorkspaceFile>("GET", `${dork(id)}/workspace/file`, undefined, { root, path }),
    /** A document or table a pi dork's brain saved (its card in the thread, Details › Artifacts). Cloud only. */
    readArtifact: (id: string, artifactId: string) => request<BrainArtifact>("GET", `${dork(id)}/artifacts/${enc(artifactId)}`),
    /** A link card (a dork's link_share): the page's title, description, image and domain; `unfurled: false` when it could not be read. */
    linkCard: (url: string) => request<LinkCard>("GET", "/api/links", undefined, { url }),
    /** Messages in the workspace's live chats that match `q` (each word a prefix), newest first. Cloud workspaces only. */
    searchMessages: (q: string, limit = 20) => request<{ messages: MessageHit[] }>("GET", "/api/search", undefined, { q, limit }),
    /** A file the agent linked in a message, read-only: relative to its repository, or absolute in the work directory or /tmp. */
    openWorkspaceFile: (id: string, path: string) => request<OpenedFile>("GET", `${dork(id)}/workspace/open`, undefined, { path }),
    /** Saves a file; `sha` is the version it was edited from (409 `conflict` when the sandbox has another). */
    writeWorkspaceFile: (id: string, root: string, path: string, contents: string, sha?: string) =>
      request<{ sha: string; size: number }>("PUT", `${dork(id)}/workspace/file`, { root, path, contents, sha }),
    searchFiles: (id: string, q: string, limit = 50) => request<{ files: string[]; listed: boolean; truncated: boolean }>("GET", `${dork(id)}/files`, undefined, { q, limit }),
    getMachine: (id: string) => request<DorkMachine>("GET", `${dork(id)}/machine`),
    listComments: (id: string) => request<CommentView[]>("GET", `${dork(id)}/comments`),
    addComment: (id: string, input: NewComment) => request<{ id: string }>("POST", `${dork(id)}/comments`, input),
    replyComment: (id: string, commentId: string, body: string) => request<{ id: string }>("POST", `${dork(id)}/comments/${encodeURIComponent(commentId)}/replies`, { body }),
    changeComment: (id: string, commentId: string, change: { body?: string; resolved?: boolean }) => request<object>("PATCH", `${dork(id)}/comments/${encodeURIComponent(commentId)}`, change),
    deleteComment: (id: string, commentId: string) => request<object>("DELETE", `${dork(id)}/comments/${encodeURIComponent(commentId)}`),
    /** The session's pull request, read live from GitHub (404 `not_found` when the session has none). */
    /** One of the session's pull requests by `url` (a PR it opened or follows), else its latest. */
    getPullRequest: (id: string, url?: string) => request<PullRequestView>("GET", `${dork(id)}/pr${url ? `?url=${enc(url)}` : ""}`),
    /** Merges it; `sha` pins the head that was reviewed (a newer push answers 409 `conflict`). */
    mergePullRequest: (id: string, method: MergeMethod, sha?: string, url?: string) =>
      request<{ merged: true; sha?: string } | { merged: false; queued: true }>("POST", `${dork(id)}/pr/merge`, { method, sha, url }),
    /** Marks a draft pull request ready for review. */
    markPullRequestReady: (id: string, url?: string) => request<object>("POST", `${dork(id)}/pr/ready`, { url }),
    /** Merges the base branch into the PR's branch (GitHub's "Update branch"). */
    updatePullRequestBranch: (id: string, sha?: string, url?: string) => request<object>("POST", `${dork(id)}/pr/update-branch`, { sha, url }),
    getSettings: () => request<Settings>("GET", "/api/settings"),
    /** Allow once, Always allow or Deny on a dork's request to change its own setup (docs/self-config.md). */
    decideApproval: (id: string, requestId: string, a: ApprovalAnswer) => request<{ status: string; reason?: string }>("POST", `${dork(id)}/approvals/${enc(requestId)}`, a),
    decideLocal: (id: string, requestId: string, d: LocalDecision) => request<object>("POST", `${dork(id)}/local/${enc(requestId)}`, d),
    /** Sends the values the owner typed (or a dismissal). The answer never echoes them. */
    answerInput: (id: string, requestId: string, a: InputAnswer) => request<{ saved?: string; saveError?: string }>("POST", `${dork(id)}/inputs/${enc(requestId)}`, a),
    /** Allow or Deny on an agent's vault card (docs/vault.md). */
    decideVault: (id: string, requestId: string, a: VaultAnswer) =>
      request<{ status: "allowed" | "denied" | "failed"; refs?: string[]; reason?: string }>("POST", `${dork(id)}/vault-requests/${enc(requestId)}`, a),
    /** The vault: the org's shared items and the reader's personal ones, never a value. */
    listVault: () => request<{ items: VaultItemView[] }>("GET", "/api/vault"),
    createVaultItem: (item: VaultItemInput) => request<VaultItemView>("POST", "/api/vault", item),
    updateVaultItem: (itemId: string, patch: VaultItemPatch) => request<VaultItemView>("PATCH", `/api/vault/${enc(itemId)}`, patch),
    deleteVaultItem: (itemId: string) => request<object>("DELETE", `/api/vault/${enc(itemId)}`),
    /** The member's model guide (docs/roster.md): the text their dorks pick models by, with what is connected. */
    getRoster: () => request<RosterView>("GET", "/api/roster"),
    saveRoster: (roster: Roster) => request<RosterView>("PUT", "/api/roster", roster),
    resetRoster: () => request<RosterView>("DELETE", "/api/roster"),
    /** The member's own settings, for all their dorks (when finished workers are marked done). */
    getMemberSettings: () => request<MemberSettings>("GET", "/api/member-settings"),
    saveMemberSettings: (patch: Partial<MemberSettings>) => request<MemberSettings>("PUT", "/api/member-settings", patch),
    /** Dictation (docs/dictation.md): what one recording runs on, the provider's short-lived token and never the key. The server picks among the providers this client can stream to. */
    startDictation: (languages: readonly string[]) => request<DictationGrant>("POST", "/api/dictation/session", { languages, providers: DICTATION_PROVIDERS }),
    /** A recording on the plan is over, after this many seconds of listening. The server logs it; nothing is counted. */
    endDictation: (seconds: number) => request<{ ok: boolean }>("POST", "/api/dictation/session/end", { seconds }),
    localAccess: () => request<LocalAccess>("GET", "/api/local-access"),
    phone: () => request<PhoneStatus>("GET", "/api/phone"),
    /** The Dorks Cloud account this server is signed in to (docs/mobile.md, "Desktop: Dorks Cloud"). */
    cloud: async (): Promise<CloudStatus> => {
      if (!config.directCloud) return request<CloudStatus>("GET", "/api/cloud");
      const raw = await request<{ user?: { id?: string; email?: string; name?: string | null; image?: string | null } } | null>("GET", "/api/auth/get-session");
      const u = raw?.user;
      const user: CloudUser | null = u?.id ? { id: u.id, email: u.email ?? "", name: u.name || u.email || "", image: u.image ?? null } : null;
      return { cloudUrl: base, user };
    },
    /** Starts the browser sign-in: the site's URL (with a one-time state) to open; a `dorks://auth` link brings back the code. */
    cloudStartSignIn: () => request<{ url: string }>("POST", "/api/cloud/sign-in"),
    cloudFinishSignIn: (code: string, state: string) => request<CloudStatus>("POST", "/api/cloud/sign-in/finish", { code, state }),
    cloudSignOut: () => (config.directCloud ? request<object>("POST", "/api/auth/sign-out", {}) : request<object>("DELETE", "/api/cloud/session")),
    /** Settings › Account: the profile and sessions; the picture is a PNG, JPEG or WebP of at most 2 MB, cropped square by the cloud. */
    cloudAccount: async (): Promise<CloudAccount> => {
      if (!config.directCloud) return request<CloudAccount>("GET", "/api/cloud/account");
      const [session, sessions] = await Promise.all([
        request<{ user?: { id?: string; email?: string; name?: string | null; image?: string | null } } | null>("GET", "/api/auth/get-session"),
        request<CloudAccount["sessions"]>("GET", "/v1/me/sessions"),
      ]);
      const u = session?.user;
      if (!u?.id) throw new ApiError(401, { code: "forbidden", message: "Sign in first" });
      return { user: { id: u.id, email: u.email ?? "", name: u.name || u.email || "", image: u.image ?? null }, sessions };
    },
    cloudRename: async (name: string): Promise<CloudUser> => {
      if (!config.directCloud) return request<CloudUser>("PATCH", "/api/cloud/account", { name });
      await request<object>("POST", "/api/auth/update-user", { name });
      const raw = await request<{ user?: { id?: string; email?: string; name?: string | null; image?: string | null } } | null>("GET", "/api/auth/get-session");
      const u = raw?.user;
      if (!u?.id) throw new ApiError(401, { code: "forbidden", message: "Sign in first" });
      return { id: u.id, email: u.email ?? "", name: u.name || u.email || "", image: u.image ?? null };
    },
    cloudSetAvatar: async (image: Blob): Promise<CloudUser> => {
      if (!config.directCloud) return request<CloudUser>("PUT", "/api/cloud/account/avatar", image);
      await request<{ image: string }>("POST", "/v1/me/avatar", image);
      const raw = await request<{ user?: { id?: string; email?: string; name?: string | null; image?: string | null } } | null>("GET", "/api/auth/get-session");
      const u = raw?.user;
      if (!u?.id) throw new ApiError(401, { code: "forbidden", message: "Sign in first" });
      return { id: u.id, email: u.email ?? "", name: u.name || u.email || "", image: u.image ?? null };
    },
    cloudRemoveAvatar: async (): Promise<CloudUser> => {
      if (!config.directCloud) return request<CloudUser>("DELETE", "/api/cloud/account/avatar");
      await request<object>("DELETE", "/v1/me/avatar");
      const raw = await request<{ user?: { id?: string; email?: string; name?: string | null; image?: string | null } } | null>("GET", "/api/auth/get-session");
      const u = raw?.user;
      if (!u?.id) throw new ApiError(401, { code: "forbidden", message: "Sign in first" });
      return { id: u.id, email: u.email ?? "", name: u.name || u.email || "", image: u.image ?? null };
    },
    cloudSignOutSession: (id: string) => request<object>("DELETE", config.directCloud ? `/v1/me/sessions/${encodeURIComponent(id)}` : `/api/cloud/account/sessions/${encodeURIComponent(id)}`),
    cloudSignOutOthers: () => request<{ signedOut: number }>("DELETE", config.directCloud ? "/v1/me/sessions" : "/api/cloud/account/sessions"),
    /** An org's logo (owners and admins), same rules as the picture; null removes it. */
    cloudSetOrgLogo: (orgId: string, image: Blob | null) =>
      request<{ logo: string | null }>(
        image ? (config.directCloud ? "POST" : "PUT") : "DELETE",
        config.directCloud ? `/v1/orgs/${encodeURIComponent(orgId)}/logo` : `/api/cloud/orgs/${encodeURIComponent(orgId)}/logo`,
        image ?? undefined,
      ),
    cloudPlaces: async (): Promise<CloudPlaces> => {
      if (!config.directCloud) return request<CloudPlaces>("GET", "/api/cloud/places");
      const raw = await request<unknown>("GET", "/v1/orgs");
      const orgs = decodeCloudOrgs(raw).toSorted((a, b) => Number(b.personal) - Number(a.personal));
      return { orgs };
    },
    /** An org's plan and its limits, from Dorks Cloud. */
    cloudEntitlements: (orgId: string) =>
      request<CloudEntitlements>("GET", config.directCloud ? `/v1/orgs/${encodeURIComponent(orgId)}/entitlements` : `/api/cloud/orgs/${encodeURIComponent(orgId)}/entitlements`),
    /** A Stripe page for the org, to open in the browser: the customer portal, or Checkout for Dorks Teams, monthly or yearly (owner only). */
    cloudBillingPortal: (orgId: string) =>
      request<{ url: string }>("POST", config.directCloud ? `/v1/billing/orgs/${encodeURIComponent(orgId)}/portal` : `/api/cloud/orgs/${encodeURIComponent(orgId)}/billing/portal`, {}),
    cloudCheckout: (orgId: string, opts: { annual?: boolean } = {}) =>
      request<{ url: string }>("POST", config.directCloud ? `/v1/billing/orgs/${encodeURIComponent(orgId)}/checkout` : `/api/cloud/orgs/${encodeURIComponent(orgId)}/billing/checkout`, {
        plan: "teams",
        ...(opts.annual ? { annual: true } : {}),
      }),
    cloudCreateOrg: async (name: string): Promise<CloudOrg> => {
      if (!config.directCloud) return request<CloudOrg>("POST", "/api/cloud/orgs", { name });
      const baseSlug =
        name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-|-$/g, "")
          .slice(0, 40) || "team";
      const suffix = (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID().replace(/-/g, "") : Math.random().toString(36).slice(2)).slice(0, 6);
      const created = await request<Record<string, unknown>>("POST", "/api/auth/organization/create", { name, slug: `${baseSlug}-${suffix}` });
      const org = decodeCloudOrg({ ...created, role: "owner", active: true, runtime: "cloud", cloudAvailable: true });
      if (!org) throw new ApiError(500, { code: "failed", message: "Dorks Cloud answered without an organization" });
      return org;
    },
    /** Team management, Better Auth's organization endpoints through this server (docs/mobile.md, "Desktop: Dorks Cloud"). */
    cloudOrgDetail: (organizationId: string) =>
      request<CloudOrgDetail>("GET", config.directCloud ? "/api/auth/organization/get-full-organization" : "/api/cloud/auth/organization/get-full-organization", undefined, { organizationId }),
    cloudMyInvitations: () => request<CloudInvitation[]>("GET", config.directCloud ? "/api/auth/organization/list-user-invitations" : "/api/cloud/auth/organization/list-user-invitations"),
    cloudInvitation: (id: string) => request<CloudInvitation>("GET", config.directCloud ? "/api/auth/organization/get-invitation" : "/api/cloud/auth/organization/get-invitation", undefined, { id }),
    cloudOrgAction: (action: CloudOrgAction, body: Record<string, unknown>) =>
      request<unknown>("POST", config.directCloud ? `/api/auth/organization/${action}` : `/api/cloud/auth/organization/${action}`, body),
    setLocalAccess: (enabled: boolean) => request<object>("PUT", "/api/local-access", { enabled }),
    /** `account: "personal"`: the reader's own subscriptions (their personal workspace's), from a team on the Worker. */
    updateSettings: (patch: SettingsPatch, account?: AccountScope) => request<object>("PUT", "/api/settings", patch, { account }),
    /** A team on the Worker: which subscription the reader's sessions use for Claude Code and Codex. */
    setAgentAccounts: (use: Partial<AgentAccounts["use"]>) => request<object>("PUT", "/api/agent-accounts", use),
    /** Connects Boat with the Boat CLI: at once when it is signed in, else returns the browser sign-in link to open. */
    signInBoat: () => request<{ boatSignIn: BoatSignIn | null }>("POST", "/api/boat/sign-in", {}),
    /** A Dorks Teams org: disconnects Sign in with Boat (revokes Dorks' grant at Boat); a pasted key stays. */
    signOutBoat: () => request<object>("DELETE", "/api/boat/sign-in"),
    cancelDevinSignIn: (account?: AccountScope) => request<object>("DELETE", "/api/devin/sign-in", undefined, { account }),
    signInDevin: (account?: AccountScope) => request<{ url: string }>("POST", "/api/devin/sign-in", {}, { account }),
    finishDevinSignIn: (url: string, account?: AccountScope) => request<object>("POST", "/api/devin/sign-in/finish", { url }, { account }),
    signInAntigravity: (account?: AccountScope) => request<{ antigravitySignIn: AntigravitySignIn | null }>("POST", "/api/antigravity/sign-in", {}, { account }),
    finishAntigravitySignIn: (url: string, account?: AccountScope) => request<{ antigravitySignIn: AntigravitySignIn | null }>("POST", "/api/antigravity/sign-in/finish", { url }, { account }),
    signInCodex: (opts: { device?: boolean } = {}, account?: AccountScope) => request<{ codexSignIn: CodexSignIn | null }>("POST", "/api/codex/sign-in", opts, { account }),
    finishCodexSignIn: (url: string, account?: AccountScope) => request<{ codexSignIn: CodexSignIn | null }>("POST", "/api/codex/sign-in/finish", { url }, { account }),
    /** Makes a provider's credential on the reader's connected Mac and saves it to this workspace's settings (dorks-cloud src/runtime/connect.ts). */
    startConnect: (provider: ConnectProvider, region?: string) => request<ConnectFlow>("POST", `/api/connect/${provider}`, region ? { region } : {}),
    connectFlow: (id: string) => request<ConnectFlow>("GET", `/api/connect/${encodeURIComponent(id)}`),
    signOutCodex: (account?: AccountScope) => request<object>("DELETE", "/api/codex/sign-in", undefined, { account }),
    getSnapshot: () => request<SnapshotStatus>("GET", "/api/snapshot"),
    /** Starts the build (idempotent: returns the current status if one is running or the snapshot is current). */
    buildSnapshot: (force = false) => request<SnapshotStatus>("POST", "/api/snapshot/build", force ? { force: true } : {}),
    getUsage: (fresh = false) => request<Usage>("GET", fresh ? "/api/usage?fresh=1" : "/api/usage"),
    /** `fresh`: read the GitHub CLI and GitHub again instead of the server's short cache. */
    getSentryProjects: () => request<SentryProjects>("GET", "/api/sentry/projects"),
    /** Cloud orgs: the Dorks Agents app's installations linked to the org, and the install link (`returnTo`: where GitHub's round trip ends). */
    getGithubConnection: () => request<GithubConnection>("GET", "/api/github"),
    githubInstallUrl: (returnTo: string) => request<{ url: string }>("POST", "/api/github/install", { returnTo }),
    githubAuthorizeUrl: (returnTo: string) => request<{ url: string }>("POST", "/api/github/authorize", { returnTo }),
    /**
     * The app finishes a GitHub authorization sent back to it (`…&code&state`): the member's own account, or an install, which links the
     * installation (`installation`, its account) and authorizes the installer too. `account`: the login their sessions now use.
     */
    finishGithubAuthorization: (code: string, state: string) => request<{ account: string | null; installation?: string }>("POST", "/api/github/authorize/finish", { code, state }),
    getGithubRepos: (fresh = false) => request<GithubRepos>("GET", fresh ? "/api/github/repos?fresh=1" : "/api/github/repos"),
    listSecrets: () => request<string[]>("GET", "/api/secrets"),
    setSecret: (name: string, value: string) => request<object>("PUT", `/api/secrets/${enc(name)}`, { value }),
    deleteSecret: (name: string) => request<object>("DELETE", `/api/secrets/${enc(name)}`),
    listMcpServers: () => request<McpServerView[]>("GET", "/api/mcp-servers"),
    putMcpServer: (name: string, input: McpServerInput) => request<{ oauth?: McpOAuthState | null }>("PUT", `/api/mcp-servers/${enc(name)}`, input),
    deleteMcpServer: (name: string) => request<object>("DELETE", `/api/mcp-servers/${enc(name)}`),
    listSkills: () => request<SkillView[]>("GET", "/api/skills"),
    resolveSkills: (source: string) => request<SkillResolution>("POST", "/api/skills/resolve", { source }),
    installSkills: (source: string, skills: string[]) => request<{ installed: string[] }>("POST", "/api/skills", { source, skills }),
    updateSkill: (name: string) => request<{ updated: boolean }>("POST", `/api/skills/${enc(name)}/update`),
    deleteSkill: (name: string) => request<object>("DELETE", `/api/skills/${enc(name)}`),
    /** A sign-in page for an OAuth server; the browser comes back to this server, so it sends the URL it reaches it at. */
    mcpSignIn: (name: string) => request<{ url: string }>("POST", `/api/mcp-servers/${enc(name)}/oauth`, { base: new URL(base || "/", globalThis.location?.href).origin }),
    mcpSignOut: (name: string) => request<object>("DELETE", `/api/mcp-servers/${enc(name)}/oauth`),
    // builds (docs/builds.md)
    listBuilds: () => request<BuildView[]>("GET", "/api/builds"),
    getBuild: (id: string) => request<BuildView>("GET", `/api/builds/${enc(id)}`),
    createBuild: (input: BuildInput & { name: string }) => request<{ id: string }>("POST", "/api/builds", input),
    updateBuild: (id: string, patch: BuildInput) => request<object>("PATCH", `/api/builds/${enc(id)}`, patch),
    deleteBuild: (id: string) => request<object>("DELETE", `/api/builds/${enc(id)}`),
    setDefaultBuild: (id: string, isDefault: boolean) => request<object>("PUT", `/api/builds/${enc(id)}/default`, { default: isDefault }),
    setBuildVar: (id: string, name: string, input: BuildVarInput) => request<object>("PUT", `/api/builds/${enc(id)}/vars/${enc(name)}`, input),
    deleteBuildVar: (id: string, name: string) => request<object>("DELETE", `/api/builds/${enc(id)}/vars/${enc(name)}`),
    listRuns: (id: string) => request<RunView[]>("GET", `/api/builds/${enc(id)}/runs`),
    startRun: (id: string, kind: "image" | "trial") => request<RunView>("POST", `/api/builds/${enc(id)}/runs`, { kind }),
    runLog: (id: string, runId: string, after = 0) => request<RunLog>("GET", `/api/builds/${enc(id)}/runs/${enc(runId)}/log`, undefined, { after }),
    cancelRun: (id: string, runId: string) => request<object>("POST", `/api/builds/${enc(id)}/runs/${enc(runId)}/cancel`),
    /** `reviewed`: the `updatedAt` of the draft the owner saw; a draft changed since is refused with `conflict`. */
    approveDraft: (id: string, draftId: string, reviewed: number, run = true) =>
      request<{ run: RunView | null; missing: string[] }>("POST", `/api/builds/${enc(id)}/drafts/${enc(draftId)}/approve`, { reviewed, run }),
    rejectDraft: (id: string, draftId: string, reason?: string) => request<object>("POST", `/api/builds/${enc(id)}/drafts/${enc(draftId)}/reject`, { reason }),
    // automations (docs/automations.md)
    listAutomations: () => request<AutomationView[]>("GET", "/api/automations"),
    getAutomation: (id: string) => request<AutomationView>("GET", `/api/automations/${enc(id)}`),
    /** `dorkId`: the routine's dork, whose runs wake it; absent: the org's primary dork (cloud orgs). */
    createAutomation: (input: AutomationInput & AutomationTarget) => request<{ id: string }>("POST", "/api/automations", input),
    /** Merged over the saved definition: `{enabled}` alone pauses or resumes it. */
    updateAutomation: (id: string, patch: Partial<AutomationInput & AutomationTarget>) => request<object>("PATCH", `/api/automations/${enc(id)}`, patch),
    deleteAutomation: (id: string) => request<object>("DELETE", `/api/automations/${enc(id)}`),
    listAutomationRuns: (id: string) => request<AutomationRunView[]>("GET", `/api/automations/${enc(id)}/runs`),
    runAutomation: (id: string) => request<AutomationRunView>("POST", `/api/automations/${enc(id)}/runs`),
    /** The owner's answer on a suggested routine's card: `add` turns it on, otherwise it is dismissed (deleted). */
    decideRoutine: (id: string, add: boolean) => request<object>("POST", `/api/automations/${enc(id)}/decision`, { add }),
    // the Verification (dorks-cloud src/prodlike): Worker-run orgs only; elsewhere these answer 404
    verification: () => request<VerificationView>("GET", "/api/prodlike/data"),
    verificationConnect: (returnTo?: string) => request<{ url: string }>("POST", "/api/prodlike/data/neon/connect", { returnTo }),
    verificationApiKey: (apiKey: string) => request<VerificationView>("PUT", "/api/prodlike/data/neon", { apiKey }),
    verificationProjects: () => request<{ projects: VerificationNeonProject[] }>("GET", "/api/prodlike/data/neon/projects"),
    verificationRefresh: (enabled: boolean, timezone?: string) => request<VerificationView>("PUT", "/api/prodlike/data/refresh", { enabled, timezone }),
    verificationRegions: () => request<{ regions: { id: string; name: string; default: boolean }[] }>("GET", "/api/prodlike/data/hosted/regions"),
    verificationHosted: (region: string) => request<VerificationView>("PUT", "/api/prodlike/data/hosted", { region }),
    verificationDisconnect: () => request<object>("DELETE", "/api/prodlike/data"),
    // a build's production database (per build: its source, masked copy and masking rules)
    buildProduction: (buildId: string) => request<BuildProductionView>("GET", `/api/prodlike/data/build/${enc(buildId)}`),
    buildProductionSource: (buildId: string, body: { projectId: string; timezone?: string } | { url: string; timezone?: string }) =>
      request<BuildProductionView & { copyId: string }>("PUT", `/api/prodlike/data/build/${enc(buildId)}/source`, body),
    buildProductionRules: (buildId: string, rules: { schema: string; table: string; column: string; strategy: VerificationStrategy }[]) =>
      request<BuildProductionView & { copyId: string }>("PUT", `/api/prodlike/data/build/${enc(buildId)}/rules`, { rules }),
    buildProductionCopy: (buildId: string) => request<BuildProductionView & { copyId: string }>("POST", `/api/prodlike/data/build/${enc(buildId)}/copies`),
    buildProductionRemove: (buildId: string) => request<BuildProductionView>("DELETE", `/api/prodlike/data/build/${enc(buildId)}`),
  };
}

export type DesktopOptions = { theme: "light" | "dark" };

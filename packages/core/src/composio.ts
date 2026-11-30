import type { ComposioStatus } from "@dorks/shared";

// Composio (docs/mcp.md): the apps that only sign in with OAuth (Figma, Slack, Gmail…) reach agents through one Composio MCP server.
// The owner saves a Composio API key once; it becomes the `composio` MCP server (a tool router session's URL plus the key as a header,
// sealed like any server's headers), and each app is a connected account of one Composio user that the owner signs in to in a browser.
//
// Two kinds of key work. A project key (`ak_…`, `x-api-key`) acts in one developer project as a runtime-specific user. A personal
// user key (`uak_…`, `x-user-api-key`, Composio's "For You") acts in the owner's consumer project as the owner's own Composio user,
// so the apps already connected in For You, its Instant setting and the account's credits all carry over. Composio scopes such a key
// with `x-org-id` + `x-project-id`, which the session's MCP server needs too (docs.composio.dev/docs/consumer-agents).

export const COMPOSIO_SERVER = "composio";
export const LOCAL_COMPOSIO_USER = "dorks-owner";

export class ComposioError extends Error {
  constructor(
    public readonly code: "invalid" | "failed" | "not_configured",
    message: string,
  ) {
    super(message);
  }
}

function fail(code: ComposioError["code"], message: string): never {
  throw new ComposioError(code, message);
}

type ComposioStorage = {
  read: () => Promise<{ headers: Record<string, string>; projectUserId?: string } | undefined>;
  save: (server: { transport: "http"; url: string; headers: Record<string, string> }, projectUserId: string) => Promise<unknown>;
  remove: () => Promise<unknown> | void;
};
const API = "https://backend.composio.dev/api";
const TOOLKIT = /^[a-z0-9_]{1,64}$/;
const KEY_HEADER = "x-api-key";
const USER_KEY_HEADER = "x-user-api-key";
const ORG_HEADER = "x-org-id";
const PROJECT_HEADER = "x-project-id";
const NANO_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** How to act on Composio: the headers every request (and the MCP server) carries, and the Composio user the apps belong to. */
interface Cred {
  headers: Record<string, string>;
  userId: string;
  /** A personal key's consumer project: whether Instant (tools billed to the account's credits, such as web search) is on. */
  instant?: boolean;
}

interface Account {
  id: string;
  status?: string;
  toolkit?: { slug?: string };
}

/** Composio's own explanation of a refusal (`{error: {message}}`), so the owner sees why, not just that, it failed. Redact the submitted key before exposing it. */
async function reason(res: Response, auth: Record<string, string>): Promise<string | undefined> {
  try {
    const m = ((await res.json()) as { error?: { message?: unknown } })?.error?.message;
    if (typeof m !== "string" || !m.trim()) return undefined;
    const key = auth[KEY_HEADER] ?? auth[USER_KEY_HEADER];
    return (key ? m.replaceAll(key, "[redacted]") : m).trim().slice(0, 200);
  } catch {
    return undefined;
  }
}

async function call<T>(request: typeof fetch, auth: Record<string, string>, method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await request(`${API}${path}`, {
      method,
      headers: { ...auth, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    fail("failed", "Composio could not be reached");
  }
  if (res.status === 401 || res.status === 403) {
    const why = await reason(res, auth);
    fail("invalid", why ? `Composio did not accept this API key: ${why}` : "Composio did not accept this API key");
  }
  if (!res.ok) {
    const why = await reason(res, auth);
    fail("failed", why ? `Composio answered ${res.status}: ${why}` : `Composio answered ${res.status}`);
  }
  if (res.status === 204) return undefined as T;
  try {
    return (await res.json()) as T;
  } catch {
    fail("failed", "Composio returned an unreadable response");
  }
}

/** A personal key's consumer project, resolved (and provisioned when absent) in the key's own organization. */
async function personal(request: typeof fetch, key: string, orgId?: string): Promise<Cred> {
  const auth = { [USER_KEY_HEADER]: key };
  if (!orgId) {
    const info = await call<{ project?: { org?: { id?: unknown } } }>(request, auth, "GET", "/v3.1/auth/session/info");
    if (typeof info?.project?.org?.id !== "string") fail("failed", "Composio returned no organization for this key");
    orgId = info.project.org.id;
  }
  const p = await call<{ org_id?: unknown; project_nano_id?: unknown; consumer_user_id?: unknown; config?: { enable_instant?: unknown } }>(
    request,
    { ...auth, [ORG_HEADER]: orgId },
    "POST",
    "/v3.1/org/consumer/project/resolve",
  );
  const org = typeof p?.org_id === "string" ? p.org_id : orgId;
  if (!NANO_ID.test(org) || typeof p?.project_nano_id !== "string" || !NANO_ID.test(p.project_nano_id) || typeof p.consumer_user_id !== "string" || !p.consumer_user_id)
    fail("failed", "Composio returned no personal project for this key");
  return {
    headers: { ...auth, [ORG_HEADER]: org, [PROJECT_HEADER]: p.project_nano_id },
    userId: p.consumer_user_id,
    instant: typeof p.config?.enable_instant === "boolean" ? p.config.enable_instant : undefined,
  };
}

/** Composio Tool Router backed by the runtime's encrypted MCP server store. */
export function createComposio(request: typeof fetch, storage: ComposioStorage, projectUserId: string) {
  async function savedCred(): Promise<Cred | undefined> {
    const saved = await storage.read();
    const headers = saved?.headers;
    if (headers?.[USER_KEY_HEADER]) return personal(request, headers[USER_KEY_HEADER], headers[ORG_HEADER]);
    const key = headers?.[KEY_HEADER];
    return key ? { headers: { [KEY_HEADER]: key }, userId: saved?.projectUserId ?? LOCAL_COMPOSIO_USER } : undefined;
  }

  const newSession = (c: Cred) => call<{ session_id: string; mcp: { url: string } }>(request, c.headers, "POST", "/v3.1/tool_router/session", { user_id: c.userId });

  /** Checks the key by opening a session, then saves the session's MCP server for every agent. */
  async function connect(apiKey: unknown): Promise<void> {
    if (typeof apiKey !== "string" || !apiKey.trim() || apiKey.length > 512) fail("invalid", "enter a Composio API key");
    const key = apiKey.trim();
    const saved = await storage.read();
    const userId = saved?.headers[KEY_HEADER] === key ? (saved.projectUserId ?? LOCAL_COMPOSIO_USER) : projectUserId;
    const cred = key.startsWith("uak_") ? await personal(request, key) : { headers: { [KEY_HEADER]: key }, userId };
    const s = await newSession(cred);
    if (typeof s?.mcp?.url !== "string" || !s.mcp.url.startsWith("https://")) fail("failed", "Composio returned no MCP URL");
    await storage.save({ transport: "http", url: s.mcp.url, headers: cred.headers }, userId);
  }

  async function accounts(c: Cred, toolkit?: string): Promise<Account[]> {
    const q = new URLSearchParams({ user_ids: c.userId, statuses: "ACTIVE", limit: "200" });
    if (toolkit) q.set("toolkit_slugs", toolkit);
    return (await call<{ items?: Account[] }>(request, c.headers, "GET", `/v3/connected_accounts?${q}`)).items ?? [];
  }

  /** A personal key's connected apps, from the consumer route Composio documents for user keys (docs.composio.dev/docs/consumer-agents). */
  async function consumerToolkits(c: Cred): Promise<unknown[]> {
    const q = new URLSearchParams({ user_id: c.userId });
    const r = await call<{ toolkits?: unknown }>(
      request,
      { [USER_KEY_HEADER]: c.headers[USER_KEY_HEADER]!, [ORG_HEADER]: c.headers[ORG_HEADER]! },
      "GET",
      `/v3.1/org/consumer/connected_toolkits?${q}`,
    );
    return Array.isArray(r?.toolkits) ? r.toolkits : [];
  }

  /** Whether a key is saved, and the apps signed in through it. */
  async function status(): Promise<ComposioStatus> {
    let cred: Cred | undefined;
    let slugs: unknown[];
    try {
      cred = await savedCred();
      if (!cred) return { connected: false, toolkits: [] };
      slugs = cred.headers[USER_KEY_HEADER] ? await consumerToolkits(cred) : (await accounts(cred)).map((a) => a.toolkit?.slug);
    } catch (e) {
      return { connected: true, toolkits: [], error: e instanceof ComposioError ? e.message : "Composio could not be read" };
    }
    const toolkits = slugs.filter((s): s is string => typeof s === "string" && !!s);
    return {
      connected: true,
      toolkits: [...new Set(toolkits)].sort(),
      ...(cred.headers[USER_KEY_HEADER] ? { personal: true } : {}),
      ...(cred.instant === undefined ? {} : { instant: cred.instant }),
    };
  }

  const toolkitOf = (v: string) => (TOOLKIT.test(v) ? v : fail("invalid", "unknown app"));

  async function requireCred() {
    return (await savedCred()) ?? fail("not_configured", "Add your Composio API key first.");
  }

  /** A Composio sign-in page for one app; the owner finishes it in a browser and the account shows up in `composioStatus`. */
  async function linkToolkit(toolkit: string): Promise<{ url: string }> {
    const cred = await requireCred();
    const slug = toolkitOf(toolkit);
    const s = await newSession(cred);
    if (!s?.session_id) fail("failed", "Composio returned no session ID");
    const link = await call<{ redirect_url?: string }>(request, cred.headers, "POST", `/v3.1/tool_router/session/${encodeURIComponent(s.session_id)}/link`, { toolkit: slug });
    if (typeof link?.redirect_url !== "string" || !link.redirect_url.startsWith("https://")) fail("failed", "Composio returned no sign-in link");
    return { url: link.redirect_url };
  }

  /** Signs one app out: deletes its connected accounts. A personal key does this with its org and project scope, as Composio's own CLI does (`composio connections remove`). */
  async function unlink(toolkit: string): Promise<void> {
    const cred = await requireCred();
    const slug = toolkitOf(toolkit);
    for (const a of (await accounts(cred, slug)).filter((x) => x.toolkit?.slug === slug)) await call(request, cred.headers, "DELETE", `/v3/connected_accounts/${encodeURIComponent(a.id)}`);
  }

  return { connect, disconnect: storage.remove, status, link: linkToolkit, unlink };
}

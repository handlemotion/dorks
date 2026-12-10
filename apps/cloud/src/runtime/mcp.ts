// An org's MCP servers (Customize, apps/server's services/mcpServers.ts on D1): every cloud session's agent gets them in the
// bridge's configure (mcpServerConfigs, phase 4). Header and env values may be secrets, so they are sealed in one envelope per server
// and only opened for configure. Views carry names, never values. A remote server that asks for an OAuth sign-in is `signed_out` until
// an owner or admin signs in (src/runtime/mcpOAuth.ts); its client registration and tokens are sealed in the same envelope.
import { publishSettings, realtimeFromEnv } from "../realtime/index.ts";
import { MCP_NAME, RESERVED_MCP_NAMES, type McpServerConfig, type McpServerView } from "./core";
import type { RuntimeEnv } from "./env";
import { asksForOAuth, type OAuthSealed } from "./mcpOAuthFlow";
import { openOrg, sealOrg } from "./secrets";

const MAX_SERVERS = 50;
const MAX_URL = 2048;
const MAX_VALUE_BYTES = 16 * 1024;
const MAX_ENTRIES = 32;
const HEADER_NAME = /^[A-Za-z0-9_-]{1,64}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

export class McpInvalid extends Error {}
const invalid = (m: string): never => {
  throw new McpInvalid(m);
};

export type McpOAuthState = "signed_in" | "signed_out";
type Row = {
  org_id: string;
  name: string;
  transport: "http" | "stdio";
  url: string | null;
  command: string | null;
  args: string;
  secret_names: string;
  secrets_enc: string;
  oauth: McpOAuthState | null;
  refresh_lease: string | null;
  refresh_until: number | null;
  created_at: number;
};
/** `oauth`: the client registration and tokens (src/runtime/mcpOAuth.ts). */
type Sealed = { headers: Record<string, string>; env: Record<string, string>; url?: string; oauth?: OAuthSealed };
export type { Row as McpServerRow, Sealed as McpServerSealed };
const purpose = (name: string) => `mcp-server|${name}`;

/** The URL without what may be a credential: userinfo and the query string become `…`. */
export function redactUrl(raw: string, u: URL): string {
  if (!u.username && !u.password && !u.search) return raw;
  return `${u.protocol}//${u.username || u.password ? "…@" : ""}${u.host}${u.pathname}${u.search ? "?…" : ""}`;
}

const viewOf = (r: Row): McpServerView => {
  const names = JSON.parse(r.secret_names) as { headers: string[]; env: string[] };
  return {
    name: r.name,
    transport: r.transport,
    url: r.url,
    command: r.command,
    args: JSON.parse(r.args) as string[],
    headerNames: names.headers,
    envNames: names.env,
    oauth: r.oauth ?? null,
    createdAt: r.created_at,
  };
};

const rows = async (env: RuntimeEnv, orgId: string) => (await env.DB.prepare("select * from org_mcp_servers where org_id = ? order by name").bind(orgId).all<Row>()).results;

export const listMcpServers = async (env: RuntimeEnv, orgId: string) => (await rows(env, orgId)).map(viewOf);

export const open = async (env: RuntimeEnv, r: Row) => JSON.parse(await openOrg(env, r.org_id, purpose(r.name), r.secrets_enc)) as Sealed;

/** Every server with its values in clear, for an authenticated bridge's configure only. */
export async function mcpServerConfigs(env: RuntimeEnv, orgId: string): Promise<McpServerConfig[]> {
  const out: McpServerConfig[] = [];
  for (const r of await rows(env, orgId)) {
    if (r.oauth === "signed_out") continue; // its tools would only answer 401 until an owner signs in
    const s = await open(env, r);
    out.push(
      r.transport === "http"
        ? // A signed-in server: the bridge proxies it and asks for a current token (mcp_token); the tokens never leave the Worker.
          { name: r.name, transport: "http", url: s.url ?? r.url ?? "", headers: s.headers, ...(r.oauth === "signed_in" ? { oauth: true } : {}) }
        : { name: r.name, transport: "stdio", command: r.command ?? "", args: JSON.parse(r.args) as string[], env: s.env },
    );
  }
  return out;
}

const str = (v: unknown, what: string, max: number): string => {
  if (typeof v !== "string") return invalid(`${what} must be text`);
  const t = v.trim();
  if (!t) return invalid(`${what} is required`);
  if (t.length > max) return invalid(`${what} is too long`);
  return t;
};

/** Header or env entries; a null value keeps the saved one (an edit need not re-enter a token), a name left out is removed. */
function entries(v: unknown, saved: Record<string, string>, what: string, nameRe: RegExp): Record<string, string> {
  if (v === undefined || v === null) return {};
  if (typeof v !== "object" || Array.isArray(v)) return invalid(`${what} must be an object`);
  const list = Object.entries(v as Record<string, unknown>);
  if (list.length > MAX_ENTRIES) return invalid(`too many ${what}`);
  const out: Record<string, string> = {};
  for (const [k, raw] of list) {
    const key = k.trim();
    if (!nameRe.test(key)) invalid(`bad ${what.replace(/s$/, "")} name: ${key.slice(0, 64)}`);
    if (raw === null) {
      if (!(key in saved)) invalid(`${key} has no saved value; enter one`);
      out[key] = saved[key]!;
    } else if (typeof raw !== "string" || new TextEncoder().encode(raw).length > MAX_VALUE_BYTES) invalid(`bad value for ${key}`);
    else out[key] = raw;
  }
  return out;
}

/** Adds or replaces the server `name`, then has the org's awake agents fetch configure again (they restart after the turn). */
export async function putMcpServer(env: RuntimeEnv, orgId: string, name: string, input: Record<string, unknown>, by: string | null) {
  if (input.localOnly === true) invalid("This MCP server runs on your computer. Add it to a local workspace.");
  if (!MCP_NAME.test(name)) invalid("a server name is lowercase letters, digits, - and _, starting with a letter (at most 32)");
  if (RESERVED_MCP_NAMES.includes(name)) invalid(`${name} is taken by a built-in server`);
  const prev = await env.DB.prepare("select * from org_mcp_servers where org_id = ? and name = ?").bind(orgId, name).first<Row>();
  if (!prev) {
    const n = await env.DB.prepare("select count(*) as n from org_mcp_servers where org_id = ?").bind(orgId).first<{ n: number }>();
    if ((n?.n ?? 0) >= MAX_SERVERS) invalid(`at most ${MAX_SERVERS} servers`);
  }
  const saved: Sealed = prev ? await open(env, prev) : { headers: {}, env: {} };
  const sealed: Sealed = { headers: {}, env: {} };
  let url: string | null = null;
  let command: string | null = null;
  let args: string[] = [];
  let oauth: McpOAuthState | null = null;
  if (input.transport === "http") {
    url = str(input.url, "URL", MAX_URL);
    if (prev?.transport === "http" && url === prev.url && saved.url) url = saved.url; // the redacted view's URL came back unchanged
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return invalid("enter a full URL, like https://mcp.example.com/mcp");
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") invalid("the URL must be http or https");
    sealed.headers = entries(input.headers, saved.headers, "headers", HEADER_NAME);
    sealed.url = url;
    url = redactUrl(url, parsed);
    oauth = await oauthOf(prev, saved, sealed, input.requireOAuth);
  } else if (input.transport === "stdio") {
    command = str(input.command, "command", 512);
    if (input.args !== undefined) {
      if (!Array.isArray(input.args) || input.args.length > 64 || input.args.some((a) => typeof a !== "string" || a.length > 1024)) invalid("args must be a list of strings");
      args = input.args as string[];
    }
    sealed.env = entries(input.env, saved.env, "variables", ENV_NAME);
  } else invalid("transport must be http or stdio");

  const now = Date.now();
  // A compare-and-set on the envelope read above: a token refresh (or a sign-in) that landed meanwhile is not overwritten with
  // the tokens it replaced (a rotated refresh token used again can revoke the grant).
  const { meta } = await env.DB.prepare(
    `insert into org_mcp_servers (org_id, name, transport, url, command, args, secret_names, secrets_enc, oauth, updated_by, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     on conflict (org_id, name) do update set transport = excluded.transport, url = excluded.url, command = excluded.command, args = excluded.args,
       secret_names = excluded.secret_names, secrets_enc = excluded.secrets_enc, oauth = excluded.oauth, updated_by = excluded.updated_by, updated_at = excluded.updated_at
     where org_mcp_servers.secrets_enc = ?`,
  )
    .bind(
      orgId,
      name,
      input.transport as string,
      url,
      command,
      JSON.stringify(args),
      JSON.stringify({ headers: Object.keys(sealed.headers).sort(), env: Object.keys(sealed.env).sort() }),
      await sealOrg(env, orgId, purpose(name), JSON.stringify(sealed)),
      oauth,
      by,
      prev?.created_at ?? now,
      now,
      prev?.secrets_enc ?? "",
    )
    .run();
  if (!meta.changes) invalid(`${name} changed meanwhile; try again`);
  await reconfigureAwake(env, orgId);
  return { oauth };
}

/**
 * Whether a remote server needs an OAuth sign-in (as apps/server's oauthOf). The same URL keeps its sign-in (and tokens); a new one,
 * or one without its own Authorization header, is probed without an access token and is `signed_out` when it answers 401 the
 * OAuth way.
 */
async function oauthOf(prev: Row | null, saved: Sealed, next: Sealed, requireOAuth: unknown): Promise<McpOAuthState | null> {
  if (Object.keys(next.headers).some((h) => h.toLowerCase() === "authorization")) {
    if (requireOAuth === true) invalid("Use either an Authorization header or OAuth sign-in.");
    return null;
  }
  if (prev?.transport === "http" && prev.oauth && saved.url === next.url) {
    next.oauth = saved.oauth;
    return prev.oauth;
  }
  if (await asksForOAuth(fetch, next.url!, next.headers)) return "signed_out";
  if (requireOAuth === true) invalid("Could not discover this server’s OAuth sign-in. Check the URL and try again.");
  return null;
}

export const serverRow = (env: RuntimeEnv, orgId: string, name: string) => env.DB.prepare("select * from org_mcp_servers where org_id = ? and name = ?").bind(orgId, name).first<Row>();

/**
 * Replaces a server's OAuth state and sealed values (sign-in, refresh, sign-out) when its envelope is still `from` (the one the caller
 * read): a slow refresh never undoes a sign-out or an edit. False when the row changed meanwhile. `lease`, when given, is released in
 * the same write. Awake agents restart only when `reconfigure` says so.
 */
export async function saveOAuth(env: RuntimeEnv, orgId: string, name: string, oauth: McpOAuthState, sealed: Sealed, reconfigure: boolean, from: string, lease?: string): Promise<boolean> {
  const enc = await sealOrg(env, orgId, purpose(name), JSON.stringify(sealed));
  const { meta } = await env.DB.prepare(
    `update org_mcp_servers set secrets_enc = ?, oauth = ?, updated_at = ?,
       refresh_lease = case when refresh_lease = ? then null else refresh_lease end, refresh_until = case when refresh_lease = ? then null else refresh_until end
     where org_id = ? and name = ? and secrets_enc = ?`,
  )
    .bind(enc, oauth, Date.now(), lease ?? null, lease ?? null, orgId, name, from)
    .run();
  if (!meta.changes) return false;
  if (reconfigure) await reconfigureAwake(env, orgId);
  return true;
}

export async function deleteMcpServer(env: RuntimeEnv, orgId: string, name: string) {
  const { meta } = await env.DB.prepare("delete from org_mcp_servers where org_id = ? and name = ?").bind(orgId, name).run();
  if (meta.changes) await reconfigureAwake(env, orgId);
  return meta.changes > 0;
}

/** Asks every awake session of the org to fetch configure again (a command on its stream), as apps/server's reconfigureAwake. */
export async function reconfigureAwake(env: RuntimeEnv, orgId: string) {
  const rt = realtimeFromEnv(env);
  if (!rt) return 0;
  const { results } = await env.DB.prepare("select id from runtime_sessions where org_id = ? and archived = 0 and deleting = 0 and state in ('creating', 'waking', 'working', 'idle')")
    .bind(orgId)
    .all<{ id: string }>();
  await Promise.all([
    publishSettings(env, orgId),
    ...results.map(({ id }) => {
      // A "cfg-" cid: the bridge's state route treats the ack of any other cid as a consumed user message (and clears `queued`).
      const cid = `cfg-${crypto.randomUUID().replaceAll("-", "")}`;
      return rt
        .sendCommand(orgId, id, { cid, body: JSON.stringify({ t: "fetch_configure", id: cid }), by: "system" })
        .catch((e) => console.error("reconfigure", id, e instanceof Error ? e.message : e));
    }),
  ]);
  return results.length;
}

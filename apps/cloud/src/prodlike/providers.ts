// Prod-like testing, v0 (docs/prod-like-testing.md): the database branch a session's box gets instead of an empty database.
// A provider makes one branch per session from the org's scrubbed parent, hands back the connection string the box uses, and deletes
// it when the session ends. No Worker imports: the unit tests run this under node --test with a fake fetch.
//
//   neon         Neon's API (copy-on-write branches): POST /projects/:p/branches with a compute endpoint, the box role's password
//                reset on that branch only (so the box's credential works nowhere else), DELETE when the session ends. The
//                credential is a Neon API key with access to that project.
//   pg_template  A Neon-hosted Postgres without the API (a neon.new database, which cannot branch): CREATE DATABASE ... TEMPLATE
//                of a locked, already scrubbed golden database, with a login role of its own that owns it. A full copy, not
//                copy-on-write: for small databases and for proving the path. The credential is the owner's connection string.
//                Runs SQL over Neon's HTTP endpoint (fetch), so no TCP driver in the Worker.

export type ProviderName = "neon" | "pg_template";
export const PROVIDERS: ProviderName[] = ["neon", "pg_template"];

/** suspendSeconds: the box compute's scale-to-zero delay; unset, the plan's default (5 minutes). Neon's Free plan refuses any value (412). */
export type NeonConfig = {
  projectId: string;
  parentBranchId?: string;
  database: string;
  role: string;
  maxCu?: number;
  ttlHours?: number;
  suspendSeconds?: number;
  /** Set up by Connect Neon (src/prodlike/setup.ts): the credential is the org's Neon connection, the parent the scrubbed branch Dorks built. */
  managed?: true;
  /** Branch from the project's default branch (production, unscrubbed): only when the owner says so explicitly. */
  allowDefaultParent?: true;
};
export type TemplateConfig = { golden: string };
export type ProviderConfig = NeonConfig | TemplateConfig;

export interface Branch {
  /** What remove() needs: the Neon branch id, or the database (and role) name. */
  ref: string;
  /** The box's connection string. Secret: sealed at rest, handed only to the session's bridge in configure. */
  url: string;
}

export interface BranchProvider {
  /** The session's branch, created, or adopted when a retried call finds it already there (same name). */
  create(name: string): Promise<Branch>;
  /** Deletes it. Already gone is not an error. */
  remove(ref: string): Promise<void>;
  /** The ref of the branch called `name`, if one exists: for a delete whose creator died before it recorded the ref. */
  find(name: string): Promise<string | null>;
  /** Setup's check of the credential and the config: what a box will branch from. */
  check(): Promise<string>;
}

export class ProviderError extends Error {
  readonly retryable: boolean;
  constructor(message: string, retryable = false) {
    super(message);
    this.retryable = retryable;
  }
}

/** A branch, database or role name: lowercase letters, digits and _ or -, starting with a letter. Never interpolated otherwise. */
export const BRANCH_NAME = /^[a-z][a-z0-9_-]{0,62}$/;
const IDENT = /^[a-z_][a-z0-9_]{0,62}$/;
export const branchName = (sessionId: string) => `dorks_${sessionId.replaceAll("-", "").toLowerCase().slice(0, 32)}`;

/** 32 random characters from [A-Za-z0-9] with each class present (Neon refuses weak passwords), so it needs no quoting anywhere. */
export function password(): string {
  const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  for (;;) {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const p = Array.from(bytes, (b) => abc[b % abc.length]).join("");
    if (/[A-Z]/.test(p) && /[a-z]/.test(p) && /[0-9]/.test(p)) return p;
  }
}

// ---------------------------------------------------------------- validation (setup input)
export function parseConfig(provider: unknown, raw: unknown): { provider: ProviderName; config: ProviderConfig } {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const str = (k: string, re: RegExp, what: string) => {
    const v = o[k];
    if (typeof v !== "string" || !re.test(v)) throw new ProviderError(`${what} is missing or not valid`);
    return v;
  };
  if (provider === "neon") {
    const config: NeonConfig = {
      projectId: str("projectId", /^[a-z0-9-]{1,64}$/, "projectId"),
      database: str("database", IDENT, "database"),
      role: str("role", IDENT, "role"),
    };
    if (o.parentBranchId !== undefined) config.parentBranchId = str("parentBranchId", /^br-[a-z0-9-]{1,60}$/, "parentBranchId");
    // Fail closed: without a parent, boxes would branch from the default branch, which is production and unscrubbed.
    else if (o.allowDefaultParent === true) config.allowDefaultParent = true;
    else throw new ProviderError("parentBranchId is required: the scrubbed branch boxes branch from (allowDefaultParent: true branches from production, unscrubbed)");
    if (o.managed === true) config.managed = true;
    if (o.maxCu !== undefined) {
      if (typeof o.maxCu !== "number" || ![0.25, 0.5, 1, 2, 4].includes(o.maxCu)) throw new ProviderError("maxCu must be 0.25, 0.5, 1, 2 or 4");
      config.maxCu = o.maxCu;
    }
    if (o.suspendSeconds !== undefined) {
      if (typeof o.suspendSeconds !== "number" || !Number.isInteger(o.suspendSeconds) || o.suspendSeconds < 60 || o.suspendSeconds > 604800)
        throw new ProviderError("suspendSeconds must be 60 to 604800");
      config.suspendSeconds = o.suspendSeconds;
    }
    if (o.ttlHours !== undefined) {
      if (typeof o.ttlHours !== "number" || !(o.ttlHours >= 1 && o.ttlHours <= 24 * 30)) throw new ProviderError("ttlHours must be 1 to 720");
      config.ttlHours = o.ttlHours;
    }
    return { provider, config };
  }
  if (provider === "pg_template") return { provider, config: { golden: str("golden", IDENT, "golden") } };
  throw new ProviderError(`provider must be one of ${PROVIDERS.join(", ")}`);
}

/** The credential's shape, checked before it is sealed: a Neon API key, or a postgres URL to a Neon host (the Worker fetches only there). */
export function checkCredential(provider: ProviderName, credential: unknown): string {
  if (typeof credential !== "string" || !credential.trim() || credential.length > 4096) throw new ProviderError("credential is required");
  const c = credential.trim();
  if (provider === "neon") {
    if (!/^[A-Za-z0-9_-]{16,256}$/.test(c)) throw new ProviderError("credential must be a Neon API key");
    return c;
  }
  let u: URL;
  try {
    u = new URL(c);
  } catch {
    throw new ProviderError("credential must be a postgresql:// connection string");
  }
  if (!/^postgres(ql)?:$/.test(u.protocol) || !u.username || !u.password) throw new ProviderError("credential must be a postgresql:// connection string with a user and password");
  if (!/\.neon\.tech$/.test(u.hostname)) throw new ProviderError("pg_template runs SQL over Neon's HTTP endpoint: the host must be a Neon one (*.neon.tech)");
  return c;
}

// ---------------------------------------------------------------- neon (the API)
const NEON_API = "https://console.neon.tech/api/v2";

export type NeonOpts = { fetch?: typeof fetch; api?: string; sleep?: (ms: number) => Promise<void> };
export type NeonOp = { id: string; status: string };
export interface NeonApi {
  /** One call; 423 (another operation running on the project) and 429 retried, a 5xx thrown (retryable). */
  call<T>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }>;
  fail(what: string, r: { status: number; body: unknown }): never;
  /** Waits for a project's operations (a create, a role, a password reset) to finish. */
  settle(projectId: string, ops: NeonOp[] | undefined): Promise<void>;
  nap(ms: number): Promise<void>;
}

/** Neon's API with an API key: what the provider and the setup (src/prodlike/setup.ts) both call. */
export function neonApi(apiKey: string, opts: NeonOpts = {}): NeonApi {
  const f = opts.fetch ?? fetch;
  const api = opts.api ?? NEON_API;
  const nap = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  async function call<T>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> {
    // 423: another operation is running on the project (Neon serializes them); 429: rate limited. Both clear within seconds.
    for (let attempt = 0; ; attempt++) {
      const res = await f(api + path, {
        method,
        headers: { authorization: `Bearer ${apiKey}`, accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      if ((res.status === 423 || res.status === 429) && attempt < 20) {
        await nap(Math.min(2000, 250 * (attempt + 1)));
        continue;
      }
      const text = await res.text();
      let parsed: unknown = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        parsed = { message: text.slice(0, 200) };
      }
      if (res.status >= 500) throw new ProviderError(`Neon API ${method} ${path.split("?")[0]}: ${res.status}`, true);
      return { status: res.status, body: parsed as T };
    }
  }
  const fail = (what: string, r: { status: number; body: unknown }): never => {
    const m = (r.body as { message?: string } | null)?.message ?? "";
    throw new ProviderError(`Neon API ${what}: ${r.status}${m ? ` ${m.slice(0, 200)}` : ""}`, r.status === 429);
  };
  async function settle(projectId: string, ops: NeonOp[] | undefined) {
    for (const op of ops ?? []) {
      for (let i = 0; ; i++) {
        const r = await call<{ operation: NeonOp }>("GET", `/projects/${encodeURIComponent(projectId)}/operations/${op.id}`);
        if (r.status !== 200) fail("operation", r);
        const s = r.body.operation.status;
        if (s === "finished" || s === "skipped") break;
        if (s === "failed" || s === "error" || s === "cancelled") throw new ProviderError(`Neon operation ${op.id} ${s}`, true);
        if (i > 120) throw new ProviderError(`Neon operation ${op.id} still ${s}`, true);
        await nap(i < 10 ? 100 : 500);
      }
    }
  }
  return { call, fail, settle, nap };
}

export function neonProvider(apiKey: string, config: NeonConfig, opts: NeonOpts = {}): BranchProvider {
  const neon = neonApi(apiKey, opts);
  const { call, fail } = neon;
  const p = `/projects/${encodeURIComponent(config.projectId)}`;
  type Op = NeonOp;
  const settle = (ops: Op[] | undefined) => neon.settle(config.projectId, ops);
  type Endpoint = { id: string; host: string; type: string };
  async function endpointOf(branchId: string): Promise<Endpoint> {
    const r = await call<{ endpoints: Endpoint[] }>("GET", `${p}/branches/${branchId}/endpoints`);
    if (r.status !== 200) fail("endpoints", r);
    const e = r.body.endpoints.find((x) => x.type === "read_write");
    if (!e) throw new ProviderError(`branch ${branchId} has no read_write endpoint`);
    return e;
  }
  return {
    async create(name) {
      if (!BRANCH_NAME.test(name)) throw new ProviderError("not a branch name");
      // A retried create finds its own branch by name and adopts it (Neon does not enforce unique names).
      let branchId = (await this.find(name)) ?? undefined;
      let host: string;
      if (branchId) host = (await endpointOf(branchId)).host;
      else {
        const ttl = config.ttlHours ?? 24 * 7; // a backstop: a branch whose delete never ran expires at Neon on its own
        const r = await call<{ branch: { id: string }; endpoints: Endpoint[]; operations: Op[] }>("POST", `${p}/branches`, {
          branch: { name, ...(config.parentBranchId ? { parent_id: config.parentBranchId } : {}), expires_at: new Date(Date.now() + ttl * 3600_000).toISOString().replace(/\.\d{3}Z$/, "Z") },
          endpoints: [
            { type: "read_write", autoscaling_limit_min_cu: 0.25, autoscaling_limit_max_cu: config.maxCu ?? 1, ...(config.suspendSeconds ? { suspend_timeout_seconds: config.suspendSeconds } : {}) },
          ],
        });
        if (r.status !== 201 && r.status !== 200) fail("create branch", r);
        branchId = r.body.branch.id;
        host = r.body.endpoints[0]?.host ?? (await endpointOf(branchId)).host;
        await settle(r.body.operations);
      }
      // The box role's password, reset on this branch only: the parent's password (and every other branch's) stays unknown to the box.
      const pw = await call<{ role: { password: string }; operations: Op[] }>("POST", `${p}/branches/${branchId}/roles/${encodeURIComponent(config.role)}/reset_password`);
      if (pw.status !== 200) fail("reset the box role's password", pw);
      await settle(pw.body.operations);
      const u = new URL(`postgresql://${host}/${config.database}`);
      u.username = config.role;
      u.password = pw.body.role.password;
      u.searchParams.set("sslmode", "require");
      return { ref: branchId, url: u.toString() };
    },
    async find(name) {
      const found = await call<{ branches: { id: string; name: string }[] }>("GET", `${p}/branches?search=${encodeURIComponent(name)}`);
      if (found.status !== 200) fail("list branches", found);
      return found.body.branches.find((b) => b.name === name)?.id ?? null;
    },
    async remove(ref) {
      if (!/^br-[a-z0-9-]{1,60}$/.test(ref)) throw new ProviderError("not a Neon branch id");
      const r = await call("DELETE", `${p}/branches/${ref}`);
      if (r.status === 404) return;
      if (r.status !== 200) fail("delete branch", r);
    },
    async check() {
      const r = await call<{ project: { name: string; branch_logical_size_limit?: number } }>("GET", p);
      if (r.status !== 200) fail("project", r);
      const b = await call<{ branches: { id: string; name: string; default?: boolean }[] }>("GET", `${p}/branches`);
      if (b.status !== 200) fail("branches", b);
      const parent = config.parentBranchId ? b.body.branches.find((x) => x.id === config.parentBranchId) : b.body.branches.find((x) => x.default);
      if (!parent) throw new ProviderError(`no parent branch ${config.parentBranchId ?? "(default)"} in project ${config.projectId}`);
      if (parent.default)
        return `project ${r.body.project.name}: boxes would branch from the DEFAULT branch ${parent.name}, which is production data, unscrubbed. Point parentBranchId at the scrubbed branch.`;
      return `project ${r.body.project.name}: boxes branch from ${parent.name} (${parent.id})`;
    },
  };
}

// ---------------------------------------------------------------- pg_template (SQL over Neon's HTTP endpoint)
type SqlResult = { rows: Record<string, unknown>[] };
export type Sql = (conn: string, query: string, params?: unknown[]) => Promise<SqlResult>;

export class SqlError extends Error {
  readonly code: string | undefined;
  constructor(message: string, code: string | undefined) {
    super(message);
    this.code = code;
  }
}

/** One statement over Neon's HTTP SQL endpoint (what @neondatabase/serverless does): POST https://<host>/sql, autocommit. */
export const neonHttpSql =
  (f: typeof fetch = fetch): Sql =>
  async (conn, query, params = []) => {
    const host = new URL(conn).hostname;
    if (!/\.neon\.tech$/.test(host)) throw new SqlError("not a Neon host", undefined);
    const res = await f(`https://${host}/sql`, { method: "POST", headers: { "Neon-Connection-String": conn, "content-type": "application/json" }, body: JSON.stringify({ query, params }) });
    const body = (await res.json().catch(() => null)) as { rows?: Record<string, unknown>[]; message?: string; code?: string } | null;
    if (!res.ok) throw new SqlError(body?.message ?? `HTTP ${res.status}`, body?.code);
    return { rows: body?.rows ?? [] };
  };

const withDb = (conn: string, db: string) => {
  const u = new URL(conn);
  u.pathname = `/${db}`;
  return u.toString();
};

/** Hands every object in the box's database (copied from the golden, so owned by the admin role) to the box's role, so it can migrate. */
const reassignSql = (role: string) => `do $dorks$
declare r record;
begin
  for r in select n.nspname from pg_namespace n where n.nspname not like 'pg\\_%' and n.nspname <> 'information_schema' and pg_get_userbyid(n.nspowner) = current_user loop
    execute format('alter schema %I owner to %I', r.nspname, '${role}');
  end loop;
  for r in select n.nspname, c.relname, c.relkind from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname not like 'pg\\_%' and n.nspname <> 'information_schema' and c.relkind in ('r','p','v','m','f','S')
             and pg_get_userbyid(c.relowner) = current_user order by c.relkind = 'S' loop
    begin
      execute format('alter %s %I.%I owner to %I', case r.relkind when 'v' then 'view' when 'm' then 'materialized view' when 'f' then 'foreign table' when 'S' then 'sequence' else 'table' end, r.nspname, r.relname, '${role}');
    exception when others then null; -- a sequence a column owns moved with its table
    end;
  end loop;
end $dorks$`;

export function templateProvider(adminUrl: string, config: TemplateConfig, opts: { sql?: Sql } = {}): BranchProvider {
  const sql = opts.sql ?? neonHttpSql();
  const admin = withDb(adminUrl, "postgres"); // CREATE DATABASE runs from another database than the ones it copies
  const golden = config.golden;
  if (!IDENT.test(golden)) throw new ProviderError("not a database name");
  const ignore =
    (...codes: string[]) =>
    (e: unknown) => {
      if (e instanceof SqlError && e.code && codes.includes(e.code)) return;
      throw e;
    };
  return {
    async create(name) {
      if (!IDENT.test(name)) throw new ProviderError("not a database name");
      const pw = password();
      // The golden refuses connections (datallowconn false), so nobody reconnects between this and the copy; a pooler's idle
      // session to it would otherwise block CREATE DATABASE ... TEMPLATE for 5 s and fail it.
      await sql(admin, "select count(*) filter (where pg_terminate_backend(pid)) as n from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()", [golden]);
      await sql(admin, `create database "${name}" template "${golden}"`).catch(ignore("42P04")); // duplicate_database: a retry adopts it
      await sql(admin, `create role "${name}" login password '${pw}'`).catch(async (e) => {
        if (e instanceof SqlError && e.code === "42710") await sql(admin, `alter role "${name}" login password '${pw}'`);
        else throw e;
      });
      await sql(admin, `grant "${name}" to current_user`).catch(ignore("42710", "0LP01"));
      await sql(admin, `alter database "${name}" owner to "${name}"`);
      // Other boxes' roles (and anyone else) may not connect to this one; the role may connect only here (CONNECT on the others is
      // PUBLIC's default and is left alone: they hold the org's production data under the admin role, which grants it nothing).
      await sql(admin, `revoke connect, temporary on database "${name}" from public`);
      await sql(withDb(adminUrl, name), reassignSql(name));
      const u = new URL(withDb(adminUrl, name));
      u.username = name;
      u.password = pw;
      u.search = "";
      u.searchParams.set("sslmode", "require");
      return { ref: name, url: u.toString() };
    },
    async find(name) {
      if (!IDENT.test(name)) return null;
      const { rows } = await sql(admin, "select 1 from pg_database where datname = $1", [name]);
      return rows.length ? name : null;
    },
    async remove(ref) {
      if (!IDENT.test(ref) || ref === golden) throw new ProviderError("not a box database");
      await sql(admin, `drop database if exists "${ref}" with (force)`);
      await sql(admin, `drop role if exists "${ref}"`);
    },
    async check() {
      const { rows } = await sql(admin, "select datallowconn from pg_database where datname = $1", [golden]);
      if (!rows.length) throw new ProviderError(`no database ${golden}: create the scrubbed golden first`);
      if (rows[0].datallowconn !== false) throw new ProviderError(`${golden} still accepts connections: lock it with ALTER DATABASE ${golden} WITH ALLOW_CONNECTIONS false once it is scrubbed`);
      return `boxes copy ${golden} (locked)`;
    },
  };
}

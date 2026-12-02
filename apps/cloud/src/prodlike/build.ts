// Prod-like testing, v1 (docs/prod-like-testing.md, "Scrubbing"): the scrubbed parent every box branches from, built in the owner's
// own Neon account, from either source:
//
//   neon  a Neon project and branch (production). A child branch of it is scrubbed in place: one UPDATE per table with masked
//         columns (triggers off), materialized views refreshed, VACUUM (FULL, ANALYZE) on what was rewritten (a copy-on-write child
//         shares pages, so a dead tuple would still hold the old value, and pg_stats would still list real values).
//   url   a read-only Postgres URL. A branch of a Neon project Dorks made for it, filled through postgres_fdw with the masks applied
//         inside the SELECT, so PII never lands. The foreign server and its user mapping (the source's password) are dropped after.
//
// Fail closed: a column that may hold personal data and has no reviewed rule stops the build; after the scrub every masked value
// must be one its mask wrote and no kept text or JSON may hold an email address; any failure deletes the branch, and the boxes keep
// the parent they had (or have none). The box role exists on the scrubbed branch only, and the branch's own compute is deleted once
// it is built, so nothing connects to the parent itself. No Worker imports: the unit tests run this with a fake Neon and fake SQL.
import { neonHttpSql, ProviderError, type NeonApi, type Sql } from "./providers.ts";
import {
  applySample,
  byTable,
  columnsOf,
  copySql,
  INTROSPECT_SQL,
  qi,
  ql,
  qt,
  rulesForBuild,
  sampleSql,
  ScrubError,
  updateSql,
  verifyProblems,
  verifySql,
  type Column,
  type IntrospectRow,
  type Rule,
  type Strategy,
} from "./scrub.ts";

export type NeonSource = { kind: "neon"; projectId: string; branchId: string; database: string };
/** projectId: the project Dorks made in the owner's account to hold the copy; database: the copy's database there. */
export type UrlSource = { kind: "url"; projectId: string; database: string };
export type Source = NeonSource | UrlSource;

export type BuildDeps = { neon: NeonApi; sql?: Sql; log?: (line: string) => void; onBranch?: (id: string, name: string) => Promise<void> };
export type BuildStats = { tables: number; columns: number; masked: number; ms: number; steps: Record<string, number>; warnings: string[]; boxAccess: "owner" | "grants" };
export type Built = { branchId: string; branchName: string; stats: BuildStats; columns: Column[]; rules: Rule[]; added: string[] };

export const BOX_ROLE = "dorks_box";
export const SCRUBBED_PREFIX = "dorks-scrubbed-";
const SERVER = "dorks_source";
const CAT = "dorks_cat";
const staging = (i: number) => `dorks_src_${i}`;

const p = (projectId: string) => `/projects/${encodeURIComponent(projectId)}`;
type Endpoint = { id: string; host: string; type: string };
type Op = { id: string; status: string };

/** A name for a scrubbed parent: dorks-scrubbed-20261127-0300. */
export const scrubbedName = (now = Date.now()) => SCRUBBED_PREFIX + new Date(now).toISOString().slice(0, 16).replace(/[-:]/g, "").replace("T", "-");

/** The database's owner and a connection string as that role, on a branch (Neon's API hands out the password). */
export async function ownerUrl(neon: NeonApi, projectId: string, branchId: string, database: string): Promise<string> {
  const dbs = await neon.call<{ databases: { name: string; owner_name: string }[] }>("GET", `${p(projectId)}/branches/${branchId}/databases`);
  if (dbs.status !== 200) neon.fail("databases", dbs);
  const db = dbs.body.databases.find((d) => d.name === database);
  if (!db) throw new ProviderError(`no database ${database} on branch ${branchId}`);
  const q = new URLSearchParams({ branch_id: branchId, database_name: database, role_name: db.owner_name });
  const r = await neon.call<{ uri: string }>("GET", `${p(projectId)}/connection_uri?${q}`);
  if (r.status !== 200) neon.fail("connection_uri", r);
  return r.body.uri;
}

async function makeBranch(neon: NeonApi, projectId: string, parentId: string, name: string): Promise<{ id: string; endpoint: Endpoint }> {
  const r = await neon.call<{ branch: { id: string }; endpoints: Endpoint[]; operations: Op[] }>("POST", `${p(projectId)}/branches`, {
    branch: { name, parent_id: parentId },
    endpoints: [{ type: "read_write" }],
  });
  if (r.status !== 201 && r.status !== 200) neon.fail("create branch", r);
  await neon.settle(projectId, r.body.operations);
  return { id: r.body.branch.id, endpoint: r.body.endpoints[0] };
}

/** Deletes a branch; gone already is fine. false when Neon refuses (a branch with children: boxes still use it). */
export async function deleteBranch(neon: NeonApi, projectId: string, branchId: string): Promise<boolean> {
  const r = await neon.call<{ operations?: Op[] }>("DELETE", `${p(projectId)}/branches/${branchId}`);
  if (r.status === 404) return true;
  if (r.status !== 200) return false;
  await neon.settle(projectId, r.body.operations).catch(() => {});
  return true;
}

export async function defaultBranch(neon: NeonApi, projectId: string): Promise<{ id: string; name: string }> {
  const r = await neon.call<{ branches: { id: string; name: string; default?: boolean; primary?: boolean }[] }>("GET", `${p(projectId)}/branches`);
  if (r.status !== 200) neon.fail("branches", r);
  const b = r.body.branches.find((x) => x.default ?? x.primary);
  if (!b) throw new ProviderError(`project ${projectId} has no default branch`);
  return b;
}

const rowsOf = async <T>(sql: Sql, conn: string, q: string) => (await sql(conn, q)).rows as T[];
const json = (v: unknown) => (typeof v === "string" ? JSON.parse(v) : v) as Record<string, number> | null;

/** Columns of a database, with counts sampled from its rows (never values). `from` maps a table to where its rows are read. */
async function introspect(sql: Sql, conn: string, query: string, sampleFrom?: (c: Column) => string): Promise<Column[]> {
  const columns = columnsOf(await rowsOf<IntrospectRow>(sql, conn, query));
  if (sampleFrom)
    for (const cols of byTable(columns)) {
      if (cols[0].view) continue;
      const q = sampleSql(cols, sampleFrom(cols[0]));
      if (q) applySample(cols, (await sql(conn, q)).rows[0] as Record<string, number>);
    }
  return columns;
}

// ---------------------------------------------------------------- the URL source's foreign server

/** postgres_fdw options from a postgres:// URL. */
export function fdwOptions(url: string) {
  const u = new URL(url);
  if (!/^postgres(ql)?:$/.test(u.protocol) || !u.hostname || !u.username) throw new ScrubError("the source must be a postgresql:// URL with a host and a user");
  const dbname = decodeURIComponent(u.pathname.replace(/^\//, "")) || "postgres";
  const server: Record<string, string> = { host: u.hostname, port: u.port || "5432", dbname, sslmode: u.searchParams.get("sslmode") ?? "require" };
  return { server, user: { user: decodeURIComponent(u.username), password: decodeURIComponent(u.password) } };
}
const opts = (o: Record<string, string>) =>
  `options (${Object.entries(o)
    .map(([k, v]) => `${k} ${ql(v)}`)
    .join(", ")})`;

const CATALOG = [
  ["ns", "pg_catalog", "pg_namespace", "oid oid, nspname name"],
  ["typ", "pg_catalog", "pg_type", 'oid oid, typname name, typnamespace oid, typtype "char"'],
  ["enm", "pg_catalog", "pg_enum", "enumtypid oid, enumsortorder real, enumlabel name"],
  ["cls", "pg_catalog", "pg_class", 'oid oid, relname name, relnamespace oid, relkind "char", relispartition boolean'],
  ["con", "pg_catalog", "pg_constraint", 'conname name, contype "char", conrelid oid, conindid oid'],
  ["ext", "pg_catalog", "pg_extension", "extname name"],
  ["idx", "pg_catalog", "pg_indexes", "schemaname name, tablename name, indexname name, indexdef text"],
  ["cols", "information_schema", "columns", "table_schema text, table_name text, column_name text, column_default text, is_identity text"],
] as const;

/** The source's tables as foreign tables (in staging schemas), its enums and extensions made here first. Returns schema per staging. */
async function attachSource(sql: Sql, conn: string, url: string, warn: (w: string) => void): Promise<{ schemas: string[]; tables: Map<string, string[]> }> {
  const o = fdwOptions(url);
  await sql(conn, "create extension if not exists postgres_fdw");
  await detachSource(sql, conn, 0);
  await sql(conn, `create server ${SERVER} foreign data wrapper postgres_fdw ${opts(o.server)}`);
  await sql(conn, `create user mapping for current_user server ${SERVER} ${opts(o.user)}`);
  await sql(conn, `create schema ${CAT}`);
  for (const [name, schema, table, cols] of CATALOG) await sql(conn, `create foreign table ${CAT}.${name} (${cols}) server ${SERVER} options (schema_name ${ql(schema)}, table_name ${ql(table)})`);
  const userNs = `n.nspname not in ('pg_catalog', 'information_schema', 'pg_toast') and n.nspname !~ '^(pg_|dorks_)'`;
  for (const { extname } of await rowsOf<{ extname: string }>(sql, conn, `select extname from ${CAT}.ext where extname not in ('plpgsql', 'postgres_fdw')`))
    await sql(conn, `create extension if not exists ${qi(extname)}`).catch(() => warn(`extension ${extname} is not available on Neon`));
  const tables = new Map<string, string[]>();
  for (const r of await rowsOf<{ schema: string; table: string }>(
    sql,
    conn,
    `select n.nspname as schema, c.relname as "table" from ${CAT}.cls c join ${CAT}.ns n on n.oid = c.relnamespace where c.relkind in ('r', 'p') and not c.relispartition and ${userNs} order by 1, 2`,
  )) {
    if (!tables.has(r.schema)) tables.set(r.schema, []);
    tables.get(r.schema)!.push(r.table);
  }
  const schemas = [...tables.keys()];
  for (const s of schemas) await sql(conn, `create schema if not exists ${qi(s)}`);
  const enums = await rowsOf<{ schema: string; name: string; labels: string[] }>(
    sql,
    conn,
    `select n.nspname as schema, t.typname as name, array_agg(e.enumlabel::text order by e.enumsortorder) as labels
     from ${CAT}.typ t join ${CAT}.ns n on n.oid = t.typnamespace join ${CAT}.enm e on e.enumtypid = t.oid where t.typtype = 'e' and ${userNs} group by 1, 2`,
  );
  for (const e of enums) {
    await sql(conn, `create schema if not exists ${qi(e.schema)}`);
    await sql(conn, `create type ${qi(e.schema)}.${qi(e.name)} as enum (${e.labels.map(ql).join(", ")})`).catch((x) => {
      if (!/already exists/.test(String(x?.message))) throw x;
    });
  }
  for (const [i, s] of schemas.entries()) {
    await sql(conn, `create schema ${staging(i)}`);
    await sql(conn, `import foreign schema ${qi(s)} limit to (${tables.get(s)!.map(qi).join(", ")}) from server ${SERVER} into ${staging(i)}`);
  }
  return { schemas, tables };
}

/** Drops the foreign server, its user mapping (the source's password) and the staging schemas. */
async function detachSource(sql: Sql, conn: string, staged: number) {
  for (let i = 0; i < Math.max(staged, 1); i++) await sql(conn, `drop schema if exists ${staging(i)} cascade`);
  await sql(conn, `drop schema if exists ${CAT} cascade`);
  await sql(conn, `drop server if exists ${SERVER} cascade`); // its user mapping goes with it
}

/** The staged foreign tables, introspected as the source's own tables. */
const stagedSql = (schemas: string[]) =>
  // Function replacements: a replacement string would expand the dollar-quote in the regex.
  INTROSPECT_SQL.replace("c.relkind in ('r', 'p', 'm') and not c.relispartition", () => "c.relkind = 'f'")
    .replace("and n.nspname not in ('pg_catalog', 'information_schema', 'pg_toast') and n.nspname !~ '^(pg_|dorks_)'", () => "and n.nspname ~ '^dorks_src_[0-9]+$'")
    .replace("select n.nspname as schema", () => `select (array[${schemas.map(ql).join(", ") || "''"}])[substring(n.nspname from 'dorks_src_([0-9]+)')::int + 1] as schema`);
const stagedFrom = (schemas: string[]) => (c: Pick<Column, "schema" | "table">) => `${staging(schemas.indexOf(c.schema))}.${qi(c.table)}`;

// ---------------------------------------------------------------- build

/** Builds, checks and locks down a new scrubbed parent. Deletes its branch on any failure. */
export async function buildParent(deps: BuildDeps, source: Source, saved: Rule[], salt: string, opts: { sourceUrl?: string; name?: string; boxRole?: string } = {}): Promise<Built> {
  const sql = deps.sql ?? neonHttpSql();
  const log = deps.log ?? (() => {});
  const role = opts.boxRole ?? BOX_ROLE;
  const t0 = Date.now();
  const steps: Record<string, number> = {};
  const warnings: string[] = [];
  let mark = Date.now();
  const step = (name: string) => {
    steps[name] = Date.now() - mark;
    mark = Date.now();
    log(`${name} ${steps[name]} ms`);
  };
  const name = opts.name ?? scrubbedName();
  const parentId = source.kind === "neon" ? source.branchId : (await defaultBranch(deps.neon, source.projectId)).id;
  const branch = await makeBranch(deps.neon, source.projectId, parentId, name);
  await deps.onBranch?.(branch.id, name);
  step("branch");
  try {
    const conn = await ownerUrl(deps.neon, source.projectId, branch.id, source.database);
    let columns: Column[];
    let rules: Map<string, Strategy>;
    let effective: Rule[] = [];
    let added: string[] = [];
    // The rules: the saved ones, and the default for any column they do not know (the first build: every column). The counts that
    // drive the defaults are sampled here, on the work branch (a copy of production, or production through the foreign server).
    const plan = (cols: Column[]) => {
      const r = rulesForBuild(cols, saved);
      effective = r.effective;
      added = r.added.map((c) => `${c.schema}.${c.table}.${c.column}: ${c.strategy} (${c.reason})`);
      if (saved.length && added.length) warnings.push(`${added.length} new column(s) masked by default: review them`);
      return r.rules;
    };
    if (source.kind === "neon") {
      columns = await introspect(sql, conn, INTROSPECT_SQL, (c) => qt(c));
      rules = plan(columns);
      step("introspect");
      for (const cols of byTable(columns)) {
        const q = updateSql(cols, rules, salt);
        if (!q) continue;
        // Triggers would fire on every row (an audit table copying the old values, an updated_at): off for the scrub.
        const off = await sql(conn, `alter table ${qt(cols[0])} disable trigger user`).then(
          () => true,
          () => false,
        );
        await sql(conn, q);
        if (off) await sql(conn, `alter table ${qt(cols[0])} enable trigger user`);
      }
      step("scrub");
    } else {
      if (!opts.sourceUrl) throw new ScrubError("the source URL is missing");
      const { schemas } = await attachSource(sql, conn, opts.sourceUrl, (w) => warnings.push(w));
      try {
        columns = await introspect(sql, conn, stagedSql(schemas), stagedFrom(schemas));
        rules = plan(columns);
        step("introspect");
        const from = stagedFrom(schemas);
        for (const cols of byTable(columns)) {
          await sql(conn, `create table ${qt(cols[0])} (like ${from(cols[0])})`);
          await sql(conn, copySql(cols, from(cols[0]), rules, salt));
        }
        step("copy");
        await restoreKeys(sql, conn, columns, warnings);
        step("keys");
      } finally {
        await detachSource(sql, conn, schemas.length);
      }
      const left = (await sql(conn, `select (select count(*) from pg_foreign_server where srvname = '${SERVER}')::int + (select count(*) from pg_user_mappings where srvname = '${SERVER}')::int as n`))
        .rows[0];
      if (Number(left?.n)) throw new ScrubError("the source's foreign server or user mapping is still there");
    }
    const tables = byTable(columns);
    // Materialized views were computed from the unscrubbed rows: computed again from the scrubbed ones.
    for (const cols of tables.filter((t) => t[0].view)) await sql(conn, `refresh materialized view ${qt(cols[0])}`);
    for (const cols of tables) if (source.kind === "url" || cols[0].view || updateSql(cols, rules, salt)) await sql(conn, `vacuum (full, analyze) ${qt(cols[0])}`);
    step("vacuum");
    const problems: string[] = [];
    for (const cols of tables) {
      const v = verifySql(cols, rules);
      if (!v) continue;
      const row = (await sql(conn, v.sql)).rows[0] as { full?: unknown; sampled?: unknown };
      problems.push(...verifyProblems(cols, { full: json(row.full), sampled: json(row.sampled) }));
    }
    step("verify");
    if (problems.length) throw new ScrubError(`the check after the scrub failed, so boxes keep the parent they had: ${problems.slice(0, 8).join("; ")}`);
    const boxAccess = await boxRole(deps.neon, sql, conn, source.projectId, branch.id, role, [...new Set(columns.map((c) => c.schema))]);
    step("role");
    // Nothing connects to the parent itself: boxes get branches of it, each with its own compute.
    const del = await deps.neon.call<{ operations?: Op[] }>("DELETE", `${p(source.projectId)}/endpoints/${branch.endpoint.id}`);
    if (del.status === 200) await deps.neon.settle(source.projectId, del.body.operations);
    else warnings.push(`the scrubbed branch's compute could not be deleted (${del.status})`);
    step("lock");
    const masked = [...rules.values()].filter((s) => s !== "keep").length;
    return {
      branchId: branch.id,
      branchName: name,
      stats: { tables: tables.length, columns: columns.length, masked, ms: Date.now() - t0, steps, warnings, boxAccess },
      columns,
      rules: effective,
      added,
    };
  } catch (e) {
    await deleteBranch(deps.neon, source.projectId, branch.id).catch(() => false);
    throw e;
  }
}

/** URL sources: primary keys, unique and other indexes, identity and serial columns, the other defaults. Foreign keys are not copied. */
async function restoreKeys(sql: Sql, conn: string, columns: Column[], warnings: string[]) {
  const tables = new Set(columns.map((c) => `${c.schema}.${c.table}`));
  const idx = await rowsOf<{ schemaname: string; tablename: string; indexname: string; indexdef: string }>(sql, conn, `select schemaname, tablename, indexname, indexdef from ${CAT}.idx`);
  for (const i of idx.filter((x) => tables.has(`${x.schemaname}.${x.tablename}`))) await sql(conn, i.indexdef).catch((e) => warnings.push(`index ${i.indexname}: ${String(e?.message).slice(0, 120)}`));
  const cons = await rowsOf<{ schema: string; table: string; conname: string; contype: string; index: string }>(
    sql,
    conn,
    `select n.nspname as schema, t.relname as "table", c.conname, c.contype::text as contype, i.relname as index
     from ${CAT}.con c join ${CAT}.cls t on t.oid = c.conrelid join ${CAT}.ns n on n.oid = t.relnamespace join ${CAT}.cls i on i.oid = c.conindid where c.contype in ('p', 'u')`,
  );
  for (const c of cons.filter((x) => tables.has(`${x.schema}.${x.table}`)))
    await sql(conn, `alter table ${qt(c)} add constraint ${qi(c.conname)} ${c.contype === "p" ? "primary key" : "unique"} using index ${qi(c.index)}`).catch((e) =>
      warnings.push(`constraint ${c.conname}: ${String(e?.message).slice(0, 120)}`),
    );
  const defs = await rowsOf<{ table_schema: string; table_name: string; column_name: string; column_default: string | null; is_identity: string }>(
    sql,
    conn,
    `select table_schema, table_name, column_name, column_default, is_identity from ${CAT}.cols where column_default is not null or is_identity = 'YES'`,
  );
  for (const d of defs.filter((x) => tables.has(`${x.table_schema}.${x.table_name}`))) {
    const t = qt({ schema: d.table_schema, table: d.table_name });
    const col = qi(d.column_name);
    if (d.is_identity === "YES" || /^nextval\(/.test(d.column_default ?? "")) {
      await sql(conn, `alter table ${t} alter column ${col} add generated by default as identity`)
        .then(() =>
          sql(conn, `select setval(pg_get_serial_sequence(${ql(`${qi(d.table_schema)}.${qi(d.table_name)}`)}, ${ql(d.column_name)}), coalesce((select max(${col}) from ${t}), 0) + 1, false)`),
        )
        .catch((e) => warnings.push(`identity ${d.table_name}.${d.column_name}: ${String(e?.message).slice(0, 120)}`));
    } else await sql(conn, `alter table ${t} alter column ${col} set default ${d.column_default}`).catch(() => warnings.push(`default of ${d.table_name}.${d.column_name} not copied`));
  }
  warnings.push("foreign keys and check constraints are not copied from a URL source");
}

/**
 * The box role, made on the scrubbed branch only (Neon's API, so the provider can reset its password per box branch), so a box's
 * credential cannot log in to production. Migrations need to alter the existing tables, which only their owner may: the database
 * owner makes a NOLOGIN role (it holds ADMIN on what it creates), hands it every object it owns in the user schemas, and grants it
 * to the box role. Where Postgres refuses that, the box role gets rights on every table and sequence instead ("grants").
 */
async function boxRole(neon: NeonApi, sql: Sql, conn: string, projectId: string, branchId: string, role: string, schemas: string[]): Promise<"owner" | "grants"> {
  const r = await neon.call<{ operations?: Op[] }>("POST", `${p(projectId)}/branches/${branchId}/roles`, { role: { name: role } });
  if (r.status !== 201 && r.status !== 200 && r.status !== 409) neon.fail("create the box role", r);
  await neon.settle(projectId, r.body?.operations);
  const owners = `${role}_owner`;
  const userSchemas = schemas.length ? schemas : ["public"];
  const owned = await (async () => {
    await sql(conn, `create role ${qi(owners)} nologin`);
    await sql(conn, `grant ${qi(owners)} to current_user with set true, inherit true`);
    // A new owner needs CREATE on the schema its objects are in.
    for (const s of userSchemas) await sql(conn, `grant usage, create on schema ${qi(s)} to ${qi(owners)}`);
    await sql(conn, reassignSql(owners, userSchemas));
    await sql(conn, `grant ${qi(owners)} to ${qi(role)}`);
    return true;
  })().catch((e) => (console.log(`prodlike: box role ownership refused (${String(e?.message).slice(0, 120)}); grants instead`), false));
  for (const s of userSchemas) {
    const qs = [`grant usage, create on schema ${qi(s)} to ${qi(role)}`];
    if (!owned) qs.push(`grant all on all tables in schema ${qi(s)} to ${qi(role)}`, `grant all on all sequences in schema ${qi(s)} to ${qi(role)}`);
    for (const q of qs) await sql(conn, q);
  }
  return owned ? "owner" : "grants";
}

/** Hands the objects current_user owns in these schemas (tables, views, sequences, types, functions; schemas but public) to `to`. */
export const reassignSql = (to: string, schemas: string[]) => `do $dorks$
declare r record; t text := ${ql(qi(to))};
begin
  for r in select n.nspname from pg_namespace n where n.nspname = any (array[${schemas.map(ql).join(", ")}]::text[]) and n.nspname <> 'public' and pg_get_userbyid(n.nspowner) = current_user loop
    execute format('alter schema %I owner to %s', r.nspname, t);
  end loop;
  for r in select n.nspname, c.relname, c.relkind from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = any (array[${schemas.map(ql).join(", ")}]::text[]) and c.relkind in ('r', 'p', 'v', 'm', 'f', 'S') and pg_get_userbyid(c.relowner) = current_user
             and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype in ('a', 'i') and c.relkind = 'S')
           order by c.relkind = 'S' loop
    execute format('alter %s %I.%I owner to %s', case r.relkind when 'v' then 'view' when 'm' then 'materialized view' when 'f' then 'foreign table' when 'S' then 'sequence' else 'table' end, r.nspname, r.relname, t);
  end loop;
  for r in select n.nspname, t2.typname from pg_type t2 join pg_namespace n on n.oid = t2.typnamespace
           where n.nspname = any (array[${schemas.map(ql).join(", ")}]::text[]) and t2.typtype in ('e', 'd') and pg_get_userbyid(t2.typowner) = current_user loop
    execute format('alter type %I.%I owner to %s', r.nspname, r.typname, t);
  end loop;
  for r in select p.oid::regprocedure::text as f, p.prokind from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = any (array[${schemas.map(ql).join(", ")}]::text[]) and pg_get_userbyid(p.proowner) = current_user
             and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e') loop
    execute format('alter %s %s owner to %s', case r.prokind when 'p' then 'procedure' when 'a' then 'aggregate' else 'function' end, r.f, t);
  end loop;
end $dorks$`;

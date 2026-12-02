// Prod-like setup, v1 (src/prodlike/scrub.ts, src/prodlike/build.ts): the masking defaults, the owner's rules, and the build of the
// scrubbed parent against a fake Neon API and fake SQL (fail closed included). The live run is scripts/prodlike-setup-e2e.mjs.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "vite-plus/test";
import { buildParent, fdwOptions, scrubbedName } from "../../src/prodlike/build.ts";
import { neonApi, type Sql } from "../../src/prodlike/providers.ts";
import { checkRules, draftRules, infer, maskedCheck, maskExpr, rulesForBuild, ScrubError, updateSql, verifyProblems, verifySql, type Column } from "../../src/prodlike/scrub.ts";

const col = (table: string, column: string, type = "text", extra: Partial<Column> = {}): Column => ({ schema: "public", table, column, type, nullable: true, ...extra });

test("defaults: personal columns by name, type and sampled counts; harmless ones kept", () => {
  const s = (c: Column) => infer(c).strategy;
  assert.equal(s(col("customers", "email")), "email");
  assert.equal(s(col("customers", "first_name")), "name");
  assert.equal(s(col("users", "name")), "name", "name in a people table");
  assert.equal(s(col("products", "name")), "keep", "name in a products table");
  assert.equal(s(col("customers", "phone_number")), "phone");
  assert.equal(s(col("customers", "street_address")), "address");
  assert.equal(s(col("sessions", "remote_addr")), "ip");
  assert.equal(s(col("events", "source", "inet")), "ip", "by type");
  assert.equal(s(col("customers", "date_of_birth", "date")), "date");
  assert.equal(s(col("accounts", "password_hash", "text", { nullable: false })), "hash");
  assert.equal(s(col("tickets", "notes")), "redact");
  assert.equal(s(col("customers", "phone", "bigint")), "null", "a type the mask cannot take: NULL when nullable");
  assert.equal(s(col("customers", "phone", "bigint", { nullable: false })), "keep");
  assert.equal(infer(col("customers", "phone", "bigint", { nullable: false })).flagged, true, "...and flagged for review");
  assert.equal(s(col("orders", "status")), "keep");
  assert.equal(s(col("orders", "contact", "text", { sampled: 100, emailHits: 90 })), "email", "mostly emails in the sample");
  assert.equal(s(col("orders", "comment_text", "text", { sampled: 100, emailHits: 2 })), "redact");
  assert.equal(s(col("tickets", "summary", "text", { sampled: 100, emailHits: 100, emailWhole: 0 })), "redact", "free text that contains emails is redacted, not turned into one");
  assert.equal(s(col("orders", "extra", "jsonb", { sampled: 100, emailHits: 3 })), "redact", "JSON holding emails");
  assert.deepEqual(infer(col("orders", "metadata", "jsonb")), { strategy: "keep", reason: "free-form JSON: review it (the check after the scrub looks for email addresses)", flagged: true });
  assert.equal(s(col("customers", "email_lower", "text", { generated: true })), "keep", "generated columns are recomputed");
});

test("rules: the owner's choices kept over defaults; checked against the columns; new columns get their default", () => {
  const cols = [col("customers", "email", "text", { nullable: false }), col("customers", "notes"), col("orders", "status")];
  const rules = checkRules(cols, [{ schema: "public", table: "customers", column: "notes", strategy: "keep" }]);
  assert.deepEqual(
    rules.map((r) => [r.column, r.strategy]),
    [
      ["notes", "keep"],
      ["email", "email"],
      ["status", "keep"],
    ],
  );
  assert.throws(() => checkRules(cols, [{ schema: "public", table: "customers", column: "email", strategy: "null" }]), /cannot take null/, "not null cannot be NULL");
  assert.throws(() => checkRules(cols, [{ schema: "public", table: "nope", column: "x", strategy: "keep" }]), ScrubError);
  const drafted = draftRules(cols, rules);
  assert.equal(drafted.find((c) => c.column === "notes")!.strategy, "keep");
  assert.equal(
    drafted.every((c) => c.approved),
    true,
  );
  const later = [...cols, col("customers", "backup_email")];
  const b = rulesForBuild(later, rules);
  assert.equal(b.rules.get("public\u0000customers\u0000backup_email"), "email");
  assert.deepEqual(
    b.added.map((c) => c.column),
    ["backup_email"],
  );
});

test("masks: stable per salt and value, cast to the column's type; the check recognizes them, cut short by a varchar(n) too", () => {
  const md5 = (s: string) => createHash("md5").update(s).digest("hex");
  // What the SQL computes, in JS, for a few strategies: the check's regex must accept every one.
  const h = md5("salt" + "ada@realmail.io");
  const written: Record<string, string> = {
    email: `u${h.slice(0, 12)}@example.com`,
    name: `Person ${h.slice(0, 8)}`,
    phone: `+1555${h.replace(/[a-f]/g, (c) => String("abcdef".indexOf(c))).slice(0, 7)}`,
    address: `${h.replace(/[a-f]/g, (c) => String("abcdef".indexOf(c) + 1)).slice(0, 4)} Example Street`,
    hash: h,
    redact: "[redacted]",
  };
  for (const [strategy, value] of Object.entries(written)) {
    const sql = maskedCheck(col("t", "c"), strategy as never)!;
    const re = new RegExp(sql.match(/~ '(.*)'$/)![1]);
    assert.ok(re.test(value), `${strategy}: ${value} passes its check`);
    assert.ok(re.test(value.slice(0, 5)), `${strategy}: cut to 5 characters still passes`);
    assert.ok(!re.test("ada@realmail.io"), `${strategy}: an original fails it`);
  }
  assert.match(maskExpr(col("t", "c", "character varying(20)"), "email", "s'alt"), /md5\('s''alt' \|\| "c"::text\).*::character varying\(20\) end$/);
  assert.equal(maskExpr(col("t", "c"), "null", "x"), "null");
  assert.match(maskExpr(col("t", "ip", "inet"), "ip", "x"), /::inet end$/);
});

test("SQL: one UPDATE per table, the check reads unmasked values and emails in kept text", () => {
  const cols = [col("customers", "email"), col("customers", "notes"), col("customers", "plan", "public.plan")];
  const rules = new Map([
    ["public\u0000customers\u0000email", "email" as const],
    ["public\u0000customers\u0000notes", "keep" as const],
    ["public\u0000customers\u0000plan", "keep" as const],
  ]);
  assert.match(updateSql(cols, rules, "s")!, /^update "public"\."customers" set "email" = case when "email" is null/);
  assert.equal(updateSql([cols[1]], rules, "s"), null);
  const v = verifySql(cols, rules)!;
  assert.deepEqual(v.checks, [
    { column: "email", what: "unmasked" },
    { column: "notes", what: "email" },
  ]);
  assert.match(v.sql, /limit 20000/);
  assert.deepEqual(verifyProblems(cols, { full: { u0: 0 }, sampled: { e1: 3 } }), ["public.customers.notes: 3 sampled value(s) contain an email address; mask the column"]);
});

test("fdwOptions: the URL's parts, decoded; a non-postgres URL refused", () => {
  assert.deepEqual(fdwOptions("postgresql://ro%40user:p%27w@db.example.com:6543/app?sslmode=verify-full"), {
    server: { host: "db.example.com", port: "6543", dbname: "app", sslmode: "verify-full" },
    user: { user: "ro@user", password: "p'w" },
  });
  assert.throws(() => fdwOptions("mysql://x@y/z"), ScrubError);
  assert.match(scrubbedName(Date.UTC(2026, 10, 27, 3, 0)), /^dorks-scrubbed-20261127-0300$/);
});

// ---------------------------------------------------------------- the build, against fakes

function fakes(opts: { emailsLeft?: number } = {}) {
  const calls: string[] = [];
  const queries: string[] = [];
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = new URL(String(input));
    const path = u.pathname.replace(/^\/api\/v2/, "");
    const method = init?.method ?? "GET";
    calls.push(`${method} ${path}`);
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    if (method === "POST" && path === "/projects/p1/branches")
      return json(201, { branch: { id: "br-scrubbed-2" }, endpoints: [{ id: "ep-s", host: "ep-s.neon.tech", type: "read_write" }], operations: [] });
    if (path === "/projects/p1/branches/br-scrubbed-2/databases") return json(200, { databases: [{ name: "app", owner_name: "app_owner" }] });
    if (path === "/projects/p1/connection_uri") return json(200, { uri: "postgresql://app_owner:pw@ep-s.neon.tech/app?sslmode=require" });
    if (method === "POST" && path === "/projects/p1/branches/br-scrubbed-2/roles") return json(201, { role: { name: "dorks_box" }, operations: [] });
    if (method === "DELETE") return json(200, { operations: [] });
    return json(404, { message: "not found" });
  }) as typeof fetch;
  const sql: Sql = async (_conn, q) => {
    queries.push(q);
    if (q.startsWith("select n.nspname as schema"))
      return {
        rows: [
          { schema: "public", table: "customers", relkind: "r", column: "id", type: "integer", nullable: false, generated: false, rows: 2 },
          { schema: "public", table: "customers", relkind: "r", column: "email", type: "text", nullable: false, generated: false, rows: 2 },
          { schema: "public", table: "customers", relkind: "r", column: "notes", type: "text", nullable: true, generated: false, rows: 2 },
        ],
      };
    if (q.startsWith("select count(*)::int as n")) return { rows: [{ n: 2, e1: 2, w1: 2, p1: 0, e2: 1, w2: 0, p2: 0 }] };
    if (q.startsWith("select (select row_to_json"))
      return { rows: [{ full: { u1: 0, u2: 0 }, sampled: null }].map((r) => (opts.emailsLeft ? { full: { u1: 0, u2: opts.emailsLeft }, sampled: null } : r)) };
    if (q.startsWith("select current_user")) return { rows: [{ u: "app_owner" }] };
    return { rows: [] };
  };
  return { neon: neonApi("neon_test_key_0123456789", { fetch: f, api: "https://neon.test/api/v2", sleep: async () => {} }), sql, calls, queries };
}
const source = { kind: "neon" as const, projectId: "p1", branchId: "br-prod", database: "app" };

test("build (neon): a branch of production, defaults from the sample, triggers off for the UPDATE, vacuum, check, box role, compute deleted", async () => {
  const x = fakes();
  const built = await buildParent({ neon: x.neon, sql: x.sql }, source, [], "salt", { name: "dorks-scrubbed-t" });
  assert.equal(built.branchId, "br-scrubbed-2");
  assert.deepEqual(
    built.rules.map((r) => [r.column, r.strategy]),
    [
      ["id", "keep"],
      ["email", "email"],
      ["notes", "redact"],
    ],
  );
  const order = x.queries.map((q) => q.split(" ").slice(0, 3).join(" "));
  const i = (p: string) => order.findIndex((q) => q.startsWith(p));
  assert.ok(i("alter table") < i("update") && i("update") < i("vacuum (full,"), order.join(" | "));
  assert.ok(x.queries.some((q) => q === 'alter table "public"."customers" enable trigger user'));
  assert.ok(x.queries.includes('create role "dorks_box_owner" nologin'));
  assert.ok(x.queries.includes('grant "dorks_box_owner" to "dorks_box"'), "the box role owns what migrations alter");
  assert.ok(x.queries.some((q) => q.startsWith("do $dorks$") && q.includes("'\"dorks_box_owner\"'")));
  assert.equal(built.stats.boxAccess, "owner");
  assert.ok(x.calls.includes("DELETE /projects/p1/endpoints/ep-s"), "the parent's compute is deleted");
  assert.ok(!x.calls.includes("DELETE /projects/p1/branches/br-scrubbed-2"));
});

test("build (neon): fail closed: a value the check finds unmasked deletes the branch and throws", async () => {
  const x = fakes({ emailsLeft: 5 });
  await assert.rejects(buildParent({ neon: x.neon, sql: x.sql }, source, [], "salt"), /check after the scrub failed.*customers\.notes: 5 value\(s\) not masked/);
  assert.ok(x.calls.includes("DELETE /projects/p1/branches/br-scrubbed-2"));
  assert.ok(!x.calls.some((c) => c.includes("/roles")), "no box role on a parent that failed");
});

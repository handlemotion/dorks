// repo_create (src/github/repoCreate.ts through crewOp): a coordinator creates a GitHub repository as its member, after the user said
// yes. GitHub is a fake behind globalThis.fetch; the member's grant and the installation are fakes; the D1 is in-memory SQLite.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, test, vi } from "vite-plus/test";

vi.mock("cloudflare:workers", () => ({ DurableObject: class {}, WorkflowEntrypoint: class {}, WorkerEntrypoint: class {}, waitUntil: () => {} }));
let grant: { token: string; profile: { id: number; login: string; name: string } } | null;
let selection: "all" | "selected";
let installed: boolean;
vi.mock(import("../../src/github/member.ts"), async (orig) => ({ ...(await orig()), ownGrant: async () => grant as never }));
vi.mock(import("../../src/github/app.ts"), async (orig) => ({
  ...(await orig()),
  installationFor: async () => (installed ? 7 : null),
  getInstallation: async () => ({ id: 7, account: { login: "acme", type: "Organization" }, repository_selection: selection }),
}));
vi.mock(import("../../src/runtime/appRoutes.ts"), async (orig) => ({ ...(await orig()), githubRepos: async () => ({}) as never }));
const { crewOp, CrewError } = await import("../../src/runtime/crew.ts");
const { ADMIN_PERMISSION_MESSAGE } = await import("../../src/github/repoCreate.ts");

const dir = decodeURIComponent(new URL("../../migrations/", import.meta.url).pathname);
let db: DatabaseSync;
let env: Record<string, unknown>;
type Call = { method: string; path: string; auth: string; body: Record<string, unknown> | null };
let calls: Call[];
let github: (c: Call) => { status: number; json: unknown };
const realFetch = globalThis.fetch;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  for (const f of readdirSync(dir)
    .filter((n) => n.endsWith(".sql"))
    .sort())
    db.exec(readFileSync(dir + f, "utf8"));
  const stmt = (sql: string, binds: unknown[] = []) => ({
    bind: (...b: unknown[]) => stmt(sql, b),
    first: async () => (db.prepare(sql).get(...(binds as never[])) as Record<string, unknown> | undefined) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...(binds as never[])) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...(binds as never[])).changes) } }),
  });
  env = { DB: { prepare: (sql: string) => stmt(sql) }, GITHUB_API_URL: "https://github.test" };
  db.prepare("insert into runtime_sessions (id, org_id, title, mode, state, created_at, last_activity_at, created_by) values ('n1', 'org1', 'Dewey', 'nerd', 'idle', 0, 0, 'u1')").run();
  db.prepare("insert into runtime_sessions (id, org_id, title, mode, state, created_at, last_activity_at, parent_id) values ('w1', 'org1', 'W', 'code', 'idle', 0, 0, 'n1')").run();
  grant = { token: "ghu_member", profile: { id: 42, login: "octo", name: "Octo" } };
  selection = "all";
  installed = true;
  calls = [];
  github = () => ({ status: 404, json: { message: "Not Found" } });
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const c: Call = {
      method: init.method ?? "GET",
      path: new URL(url).pathname,
      auth: String((init.headers as Record<string, string>).authorization),
      body: init.body ? JSON.parse(String(init.body)) : null,
    };
    calls.push(c);
    const r = github(c);
    return new Response(r.status === 204 ? null : JSON.stringify(r.json), { status: r.status });
  }) as never;
});
afterEach(() => (globalThis.fetch = realFetch));

const create = (args: Record<string, unknown>, from = "n1") => crewOp(env as never, { id: from } as never, { tool: "repo_create", args }) as Promise<Record<string, unknown>>;
const happy = (c: Call) =>
  c.method === "POST" && /\/(user|orgs\/[^/]+)\/repos$/.test(c.path)
    ? { status: 201, json: { id: 99, full_name: `${c.path.includes("/orgs/") ? c.path.split("/")[2] : "octo"}/${c.body!.name}`, html_url: "https://github.com/x/y", private: c.body!.private } }
    : c.method === "PUT" && c.path.includes("/contents/")
      ? { status: 201, json: {} }
      : { status: 404, json: { message: "Not Found" } };

test("without confirmed nothing is created: the card text names the repository, owner and visibility (private by default)", async () => {
  const r = await create({ name: "shop" });
  assert.equal(r.status, "needs_confirmation");
  assert.equal(r.repo, "octo/shop");
  assert.equal(r.private, true);
  assert.match(String(r.message), /Ask the user first/);
  assert.deepEqual(calls, []);
});

test("confirmed creates a private repository for the member with their token, seeds the README and .gitignore", async () => {
  github = happy;
  const r = await create({ name: "shop", description: "A shop", confirmed: true });
  assert.equal(r.status, "created");
  assert.equal(r.repo, "octo/shop");
  assert.deepEqual(r.seeded, ["README.md", ".gitignore"]);
  assert.equal(r.app, "yes");
  assert.deepEqual(calls[0], { method: "POST", path: "/user/repos", auth: "Bearer ghu_member", body: { name: "shop", private: true, description: "A shop", auto_init: true } });
  assert.ok(calls.every((c) => c.auth === "Bearer ghu_member"));
  assert.ok(calls.some((c) => c.method === "PUT" && c.path === "/repos/octo/shop/contents/.gitignore"));
});

test("an organization owner uses the org endpoint; public only when asked", async () => {
  github = happy;
  const r = await create({ name: "api", owner: "acme", private: false, confirmed: true });
  assert.equal(r.repo, "acme/api");
  assert.equal(calls[0].path, "/orgs/acme/repos");
  assert.equal(calls[0].body!.private, false);
});

test("a template is generated instead of an empty repository, and nothing is seeded", async () => {
  github = (c) => (c.path === "/repos/acme/starter/generate" ? { status: 201, json: { id: 5, full_name: "octo/shop", html_url: "u", private: true } } : { status: 404, json: {} });
  const r = await create({ name: "shop", template: "acme/starter", confirmed: true });
  assert.equal(r.status, "created");
  assert.deepEqual(r.seeded, []);
  assert.deepEqual(
    calls.map((c) => c.path),
    ["/repos/acme/starter/generate"],
  );
  assert.equal(calls[0].body!.owner, "octo");
});

test("an installation on selected repositories gets the new repository added with the member's token", async () => {
  selection = "selected";
  github = (c) => (c.method === "PUT" && c.path === "/user/installations/7/repositories/99" ? { status: 204, json: {} } : happy(c));
  const r = await create({ name: "shop", owner: "acme", confirmed: true });
  assert.equal(r.app, "yes");
  assert.ok(calls.some((c) => c.method === "PUT" && c.path === "/user/installations/7/repositories/99" && c.auth === "Bearer ghu_member"));
});

test("when the member cannot add it to a selected installation, the result says where the owner does", async () => {
  selection = "selected";
  github = (c) => (c.path.startsWith("/user/installations/") ? { status: 403, json: { message: "no" } } : happy(c));
  const r = await create({ name: "shop", owner: "acme", confirmed: true });
  assert.equal(r.status, "created");
  assert.equal(r.app, "no");
  assert.equal(r.manage, "https://github.com/organizations/acme/settings/installations/7");
  assert.match(String(r.message), /add acme\/shop to the installation/);
});

test("without the Administration permission GitHub refuses, and the result tells the owner what to approve", async () => {
  github = () => ({ status: 403, json: { message: "Resource not accessible by integration" } });
  const r = await create({ name: "shop", confirmed: true });
  assert.equal(r.status, "permission_missing");
  assert.equal(r.message, ADMIN_PERMISSION_MESSAGE);
  assert.match(String(r.message), /Administration/);
  assert.equal(calls.length, 1);
});

test("an existing name, an owner without the App, and a member without GitHub are told plainly", async () => {
  github = () => ({ status: 422, json: { message: "Repository creation failed.", errors: [{ message: "name already exists on this account" }] } });
  assert.match(String((await create({ name: "shop", confirmed: true })).message), /already exists/);
  installed = false;
  const none = await create({ name: "shop", confirmed: true });
  assert.equal(none.status, "no_installation");
  grant = null;
  await assert.rejects(create({ name: "shop" }), (e: unknown) => e instanceof CrewError && e.status === 412);
});

test("bad names are refused before GitHub is asked, and a worker cannot create repositories", async () => {
  for (const name of ["", "..", "a/b", "x".repeat(101)]) await assert.rejects(create({ name, confirmed: true }), (e: unknown) => e instanceof CrewError && e.status === 400);
  await assert.rejects(create({ name: "shop", owner: "bad owner", confirmed: true }), (e: unknown) => e instanceof CrewError && e.status === 400);
  await assert.rejects(create({ name: "shop", confirmed: true }, "w1"), (e: unknown) => e instanceof CrewError && e.status === 403);
  assert.deepEqual(calls, []);
});

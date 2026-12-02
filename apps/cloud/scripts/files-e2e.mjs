// Files for a cloud session (the Files tab over the bridge's call/ret, and the composer's `@` menu) through a REAL cloud session
// (scripts/lib/cloud-e2e.mjs: real s2, Boat, Claude and handlemotion/dorks's bridge): roots, tree, read and save through the
// session API while the box is up, the save seen by the agent, a stale save refused as a conflict, refusals while asleep or for
// outsiders, and the `@` search over the bridge's `files` listing, which keeps working when the session is archived.
//
//   doppler run -p dorks -c dev_live -- doppler run -p dorks-cloud -c dev -- sh -c \
//     'S2_ADMIN_TOKEN=$S2_ACCESS_TOKEN BOAT_SNAPSHOT=my-dorks-base BRIDGE_CLI=../../infra/bridge/dist/cli.mjs node scripts/files-e2e.mjs'
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runE2E } from "./lib/cloud-e2e.mjs";

await runE2E("files", async (h) => {
  const { call, ok, check, alice, bob, mallory, api } = h;
  // The session's checkout: the bridge's work directory is a git repository (a chat session works in it).
  mkdirSync(join(h.workdir, "src"), { recursive: true });
  const readme = "# Files e2e\n\nThe first version.\n";
  writeFileSync(join(h.workdir, "README.md"), readme);
  writeFileSync(join(h.workdir, "src", "app.js"), "console.log('hi');\n");
  const git = (...a) => execFileSync("git", ["-c", "user.name=e2e", "-c", "user.email=e2e@e2e.test", ...a], { cwd: h.workdir, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-qm", "init");
  writeFileSync(join(h.workdir, "notes.txt"), "untracked\n");

  const s = await h.startSession("Reply with exactly one word: ready");
  const W = (p = "") => api(`/dorks/${s.id}/workspace${p}`);
  const asleep = await call("GET", W(), { token: alice.token });
  assert.equal(asleep.status, 409);
  assert.equal(asleep.body.error?.code ?? asleep.body.code, "sleeping");
  check("before the bridge is up: sleeping, nothing woken", { status: asleep.status });

  h.startBridge(s.id);
  await h.waitFor("the first answer", () => s.assistantText().some((t) => /ready/i.test(t)), 180_000);
  await h.waitFor("idle", async () => (await h.row(s.id)).state === "idle", 60_000);

  const t1 = Date.now();
  const { roots } = await ok(call("GET", W(), { token: bob.token }), "roots");
  const rootsMs = Date.now() - t1;
  assert.deepEqual(
    roots.map((r) => [r.id, r.name, r.branch]),
    [[".", "work", "main"]],
  );
  const tree = await ok(call("GET", W("/tree?root=."), { token: bob.token }), "tree");
  assert.ok(tree.paths.includes("README.md") && tree.paths.includes("src/app.js") && tree.paths.includes("notes.txt"), JSON.stringify(tree));
  assert.deepEqual(tree.status, [{ path: "notes.txt", status: "untracked" }]);
  const t2 = Date.now();
  const f = await ok(call("GET", W("/file?root=.&path=README.md"), { token: bob.token }), "read");
  const readMs = Date.now() - t2;
  assert.deepEqual([f.kind, f.contents, f.sha, f.size], ["text", readme, h.sha256(readme), readme.length]);
  check("member reads through the bridge's call/ret: roots, tree with git status, a file with its sha", {
    roots,
    paths: tree.paths,
    status: tree.status,
    readmeSha: f.sha.slice(0, 12),
    rootsMs,
    readMs,
  });

  const marker = `saved-${randomBytes(6).toString("hex")}`;
  const next = `${readme}${marker}\n`;
  const saved = await ok(call("PUT", W("/file"), { token: bob.token, body: { root: ".", path: "README.md", contents: next, sha: f.sha } }), "save");
  assert.deepEqual(saved, { sha: h.sha256(next), size: next.length });
  assert.equal(readFileSync(join(h.workdir, "README.md"), "utf8"), next);
  const stale = await call("PUT", W("/file"), { token: bob.token, body: { root: ".", path: "README.md", contents: "lost", sha: f.sha } });
  assert.equal(stale.status, 409);
  assert.equal(readFileSync(join(h.workdir, "README.md"), "utf8"), next);
  await h.say(s.id, "Run: tail -n 1 README.md   and reply with exactly what it printed.");
  await h.waitFor("the agent reading the saved file", () => s.assistantText().some((t) => t.includes(marker)), 180_000);
  check("save with the edited sha lands in the checkout, the agent sees it; a stale sha is a conflict", {
    saved: { sha: saved.sha.slice(0, 12), size: saved.size },
    stale: stale.status,
    staleCode: stale.body?.error?.code ?? stale.body?.code,
    agent: s.assistantText().at(-1),
  });

  const refused = {
    missingFile: (await call("GET", W("/file?root=.&path=nope.md"), { token: bob.token })).status,
    outsidePath: (await call("GET", W("/file?root=.&path=../etc/passwd"), { token: bob.token })).status,
    badRoot: (await call("GET", W("/tree?root=/abs"), { token: bob.token })).status,
    outsider: (await call("GET", W(), { token: mallory.token })).status,
    notText: (await call("PUT", W("/file"), { token: bob.token, body: { root: ".", path: "README.md", contents: 5 } })).status,
  };
  assert.deepEqual(refused, { missingFile: 404, outsidePath: 400, badRoot: 400, outsider: 404, notText: 400 });
  check("refusals", refused);

  const search = await h.waitFor(
    "the files listing",
    async () => {
      const r = await ok(call("GET", api(`/dorks/${s.id}/files?q=app`), { token: bob.token }), "search");
      return r.listed ? r : null;
    },
    60_000,
  );
  assert.equal(search.files[0], "src/app.js");
  check("@ menu: the bridge's files frame, stored and ranked", search);

  await ok(call("POST", api(`/dorks/${s.id}/archive`), { token: alice.token, body: { archived: true } }), "archive");
  const archived = (await call("GET", W(), { token: bob.token })).status;
  const stillSearch = await ok(call("GET", api(`/dorks/${s.id}/files?q=readme`), { token: bob.token }), "search archived");
  assert.equal(archived, 409);
  assert.deepEqual(stillSearch.files, ["README.md"]);
  check("archived: the Files tab says sleeping, the @ menu still answers", { workspace: archived, search: stillSearch.files });
});

// One-off live check of the Boat calls src/cloud-credit makes with an admin key (docs/cloud-credit.md, "What the live probes showed"):
// an environment, a key scoped to it, a small sandbox and a saved snapshot made with that key, both usage endpoints, then
// everything deleted and checked gone. Costs well under a cent. Prints statuses, codes and ids only, never a key.
// Its key is a throwaway with ttl 1h; production's (src/cloud-credit/boat.ts) never expire.
// Usage: BOAT_API_KEY=… [BOAT_ORG=…] node scripts/boat-probe.mjs   (e.g. doppler run -- node scripts/boat-probe.mjs)
const BASE = "https://boat.dev/api/v1";
const ADMIN = process.env.BOAT_API_KEY,
  ORG = process.env.BOAT_ORG || "";
if (!ADMIN) throw new Error("no BOAT_API_KEY");
const out = [];
const log = (...a) => {
  const s = a.join(" ");
  out.push(s);
  console.log(s);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function call(key, method, path, { body, headers = {}, query = {}, orgHeader = true } = {}) {
  const url = new URL(BASE + path);
  for (const [k, v] of Object.entries(query)) if (v) url.searchParams.set(k, v);
  const res = await fetch(url, {
    method,
    headers: { authorization: "Bearer " + key, ...(orgHeader && ORG ? { "x-boat-org": ORG } : {}), ...(body ? { "content-type": "application/json" } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, code: json.code ?? json.error?.code ?? (typeof json.error === "string" ? json.error : undefined), json };
}
const brief = (r) => `${r.status}${r.code ? " " + r.code : ""}`;
const tag = "dorks-probe-" + Math.random().toString(36).slice(2, 8);
const made = { env: null, key: null, sandboxes: [], snapshot: null };
let scoped = null;
try {
  const lim = await call(ADMIN, "GET", "/limits");
  log("GET /limits (admin key):", brief(lim), "plan", lim.json.sandboxPlanKey, "canStart", lim.json.canStart, "teamId set", !!lim.json.teamId, "teamRole", lim.json.teamRole);
  const keys = await call(ADMIN, "GET", "/api-keys");
  log("GET /api-keys:", brief(keys));
  // 1. environment
  const ce = await call(ADMIN, "POST", "/environments", { body: { name: tag }, query: { org: ORG }, orgHeader: false });
  log("POST /environments:", brief(ce));
  const env = (ce.json.environments ?? []).find((e) => e.name === tag);
  if (env) made.env = env.id;
  if (env) {
    log(
      "  new env defaults:",
      JSON.stringify({
        safeForThirdParties: env.safeForThirdParties,
        passGithub: env.passGithub,
        passSecrets: env.passSecrets,
        passSandboxCredentials: env.passSandboxCredentials,
        passAgentsCredentials: env.passAgentsCredentials,
        proxyAiCredentials: env.proxyAiCredentials,
      }),
    );
    const lock = await call(ADMIN, "PUT", "/environments/" + env.id, {
      body: { safeForThirdParties: true, passGithub: false, passSecrets: false, passSandboxCredentials: false, passAgentsCredentials: false, proxyAiCredentials: false },
      query: { org: ORG },
      orgHeader: false,
    });
    log("PUT /environments/:id (lock):", brief(lock), lock.json.environment ? JSON.stringify({ safe: lock.json.environment.safeForThirdParties, gh: lock.json.environment.passGithub }) : "");
  }
  // 2. scoped key
  const actions = [
    "sandbox.create",
    "sandbox.read",
    "sandbox.stop",
    "sandbox.resume",
    "sandbox.delete",
    "exec",
    "file.write",
    "ssh",
    "desktop",
    "host",
    "snapshot.read",
    "snapshot.write",
    "environment.read",
  ];
  const ck = await call(ADMIN, "POST", "/api-keys/scoped", { body: { name: tag, ttl: "1h", actions, environmentIds: [made.env ?? "00000000-0000-0000-0000-000000000000"] } });
  log("POST /api-keys/scoped:", brief(ck), ck.json.message ? "(" + String(ck.json.message).slice(0, 160) + ")" : "");
  if (ck.json.secret) {
    scoped = ck.json.secret;
    made.key = ck.json.apiKey?.id;
    log("  key id", made.key, "scope", JSON.stringify(ck.json.apiKey?.scope ?? {}));
  }
  if (scoped) {
    // 3. sandbox in the env with the scoped key
    const cs = await call(scoped, "POST", "/sandboxes", { body: { type: "small", name: tag, environment: tag, ttlSeconds: 900, labels: { probe: tag } } });
    log("scoped POST /sandboxes in its env:", brief(cs), cs.json.message ? "(" + String(cs.json.message).slice(0, 160) + ")" : "");
    let sid = cs.json.sandbox?.id;
    if (!sid && cs.status === 400) {
      const cs2 = await call(scoped, "POST", "/sandboxes", { body: { type: "small", name: tag, environment: tag, ttlSeconds: 900 }, orgHeader: false });
      log("  retry without x-boat-org:", brief(cs2));
      sid = cs2.json.sandbox?.id;
    }
    if (sid) {
      made.sandboxes.push(sid);
      // outside the env must be refused
      const out1 = await call(scoped, "POST", "/sandboxes", { body: { type: "small", name: tag + "-x", noEnv: true, ttlSeconds: 600 } });
      log("scoped POST /sandboxes with noEnv (outside its env):", brief(out1));
      if (out1.json.sandbox?.id) made.sandboxes.push(out1.json.sandbox.id);
      const out2 = await call(scoped, "POST", "/sandboxes", { body: { type: "small", name: tag + "-y", ttlSeconds: 600 } });
      log("scoped POST /sandboxes with no environment (base):", brief(out2));
      if (out2.json.sandbox?.id) made.sandboxes.push(out2.json.sandbox.id);
      const t0 = Date.now();
      let state;
      for (;;) {
        const g = await call(scoped, "GET", "/sandboxes/" + sid);
        state = g.json.sandbox?.state ?? g.json.state;
        if (["ready", "idle", "running", "error", "cancelled"].includes(state) || Date.now() - t0 > 180000) break;
        await sleep(3000);
      }
      log("sandbox", sid, "state", state, "after", Math.round((Date.now() - t0) / 1000), "s");
      const ex = await call(scoped, "POST", "/sandboxes/" + sid + "/commands", { body: { command: "echo hi > /home/user/probe.txt && echo ok" } });
      log("scoped exec:", brief(ex), "exit", ex.json.exitCode);
      // 4. snapshot with the scoped key
      const ss = await call(scoped, "POST", "/saved-snapshots", { body: { sandboxId: sid, name: tag } });
      log("scoped POST /saved-snapshots:", brief(ss), ss.json.message ? "(" + String(ss.json.message).slice(0, 160) + ")" : "");
      if (ss.status === 202 || ss.json.snapshot) {
        made.snapshot = tag;
        const t1 = Date.now();
        let st;
        for (;;) {
          const g = await call(scoped, "GET", "/saved-snapshots/" + tag);
          st = g.json.snapshot?.status;
          if (st !== "saving" || Date.now() - t1 > 180000) {
            log("  snapshot status", st, "via scoped GET", brief(g));
            break;
          }
          await sleep(3000);
        }
        const ga = await call(ADMIN, "GET", "/saved-snapshots/" + tag);
        log("  admin GET /saved-snapshots/:name:", brief(ga));
      }
      // 5. usage
      const u1 = await call(scoped, "GET", "/sandboxes/" + sid + "/usage");
      log("scoped GET /sandboxes/:id/usage:", brief(u1), JSON.stringify({ seconds: u1.json.seconds, running: u1.json.running, mult: u1.json.billingMultiplier, dollars: u1.json.dollars }));
      const u2 = await call(ADMIN, "GET", "/sandboxes/" + sid + "/usage", { query: { since: String(Math.floor(t0 / 1000) - 60), until: String(Math.floor(Date.now() / 1000)) } });
      log("admin GET /sandboxes/:id/usage?since&until:", brief(u2), JSON.stringify({ seconds: u2.json.seconds, running: u2.json.running }));
      const ku = await call(ADMIN, "GET", "/api-keys/" + made.key + "/usage");
      log(
        "admin GET /api-keys/:id/usage:",
        brief(ku),
        "createdResources",
        JSON.stringify((ku.json.createdResources ?? []).map((r) => r.kind + ":" + r.id)),
        "scope.environments",
        JSON.stringify(ku.json.scope?.environments),
      );
    }
  }
} catch (e) {
  log("ERROR", e.message);
} finally {
  // cleanup, admin key
  if (made.snapshot) {
    const d = await call(ADMIN, "DELETE", "/saved-snapshots/" + made.snapshot);
    log("cleanup DELETE snapshot:", brief(d));
  }
  for (const id of made.sandboxes) {
    const d = await call(ADMIN, "DELETE", "/sandboxes/" + id, { headers: { "x-ascii-confirm-delete": id } });
    log("cleanup DELETE sandbox", id, ":", brief(d));
  }
  if (made.key) {
    const d = await call(ADMIN, "DELETE", "/api-keys/" + made.key);
    log("cleanup revoke key:", brief(d));
  }
  if (made.env) {
    // the environment may refuse deletion while its sandbox is still being deleted
    for (let i = 0; i < 20; i++) {
      const d = await call(ADMIN, "DELETE", "/environments/" + made.env, { query: { org: ORG }, orgHeader: false });
      if (d.status < 300 || d.status === 404) {
        log("cleanup DELETE env:", brief(d));
        break;
      }
      if (i === 19) log("cleanup DELETE env FAILED:", brief(d));
      await sleep(5000);
    }
  }
  // verify
  await sleep(5000);
  for (const id of made.sandboxes) {
    const g = await call(ADMIN, "GET", "/sandboxes/" + id);
    log("verify sandbox", id, ":", brief(g), g.json.sandbox?.state ?? g.json.state ?? "");
  }
  if (made.snapshot) {
    const g = await call(ADMIN, "GET", "/saved-snapshots/" + made.snapshot);
    log("verify snapshot:", brief(g));
  }
  const envs = await call(ADMIN, "GET", "/environments", { query: { org: ORG }, orgHeader: false });
  log("verify env gone:", !(envs.json.environments ?? []).some((e) => e.name === tag));
  const ks = await call(ADMIN, "GET", "/api-keys");
  log("verify key gone:", !(ks.json.apiKeys ?? []).some((k) => k.id === made.key && !k.revokedAt));
  const left = await call(ADMIN, "GET", "/sandboxes", { query: { label: "probe=" + tag } });
  log("verify no labeled sandboxes left:", brief(left), (left.json.sandboxes ?? []).map((s) => s.id + ":" + s.state).join(",") || "none");
}

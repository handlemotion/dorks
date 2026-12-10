// A fake Boat API (https://docs.boat.dev/api) for scripts/smoke.mjs: just the calls src/cloud-credit makes (and a session sandbox's lifecycle), with the shapes the docs
// give, kept in memory. Point the Worker at it with BOAT_API_URL=http://127.0.0.1:8789/api/v1 (.dev.vars.example).
import { createServer } from "node:http";

export function fakeBoat(port = 8789) {
  const state = {
    calls: [],
    environments: new Map(), // id -> {id, name, ...flags}
    keys: new Map(), // id -> {id, secret, environmentIds, actions, revoked}
    sandboxes: new Map(), // id -> {id, name, state, body, usage: [[epochSeconds, seconds]], createdBy}
  };
  let n = 0;
  const alphabet = "23456789abcdefghjkmnpqrstuvwxyz";
  const boxId = () => "bx_" + Array.from({ length: 8 }, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join("");
  const idem = new Map();

  /** Adds a sandbox as if a session had been started with the org's scoped key. */
  state.addOrgSandbox = (keyId) => {
    const id = boxId();
    state.sandboxes.set(id, { id, name: "dork", state: "running", usage: [], createdBy: keyId });
    return id;
  };
  /** Records `seconds` of billable time for a sandbox, at now. */
  state.run = (id, seconds) => state.sandboxes.get(id).usage.push([Math.floor(Date.now() / 1000), seconds]);

  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
    const url = new URL(req.url, "http://boat");
    const path = url.pathname.replace(/^\/api\/v1/, "");
    const send = (status, json) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(json));
    };
    const err = (status, code) => send(status, { ok: false, status, code, message: code });
    state.calls.push({ method: req.method, path, body, headers: req.headers });
    if (req.headers.authorization !== "Bearer boat_fake_local") return err(401, "unauthorized");
    let m;

    if (req.method === "GET" && path === "/environments") return send(200, { ok: true, environments: [...state.environments.values()] });
    if (req.method === "POST" && path === "/environments") {
      if ([...state.environments.values()].some((e) => e.name === body.name)) return err(409, "conflict");
      const env = { id: crypto.randomUUID(), name: body.name, safeForThirdParties: false, passGithub: true, passSecrets: true };
      state.environments.set(env.id, env);
      return send(200, { ok: true, type: "environments.list", environments: [...state.environments.values()] });
    }
    if ((m = path.match(/^\/environments\/([^/]+)$/))) {
      const env = state.environments.get(m[1]);
      if (!env) return err(404, "not_found");
      if (req.method === "PUT") return send(200, { success: true, environment: Object.assign(env, body) });
      if (req.method === "DELETE") {
        state.environments.delete(m[1]);
        return send(200, { success: true, environment: env });
      }
    }

    if (req.method === "POST" && path === "/api-keys/scoped") {
      // Like Dorks' real admin key, this one expires (in 90 days), and Boat refuses a key that would outlive it.
      const m = /^(\d+)([hd])$/.exec(body.ttl ?? "90d");
      if (!m || Number(m[1]) * (m[2] === "d" ? 24 : 1) > 90 * 24) return err(403, "api_key_action_forbidden");
      // keyExpirySkewMs: the smoke test ages a new key to check that one near its expiry is replaced.
      const expiresAt = new Date(Date.now() + Number(m[1]) * (m[2] === "d" ? 86400_000 : 3600_000) - (state.keyExpirySkewMs ?? 0)).toISOString();
      const key = { id: `key_${++n}`, secret: `boat_scoped_${n}_${crypto.randomUUID()}`, ...body, expiresAt, revoked: false };
      state.keys.set(key.id, key);
      return send(201, { ok: true, apiKey: { id: key.id, name: body.name, expiresAt, scope: { actions: body.actions } }, secret: key.secret });
    }
    if ((m = path.match(/^\/api-keys\/([^/]+)(\/usage)?$/))) {
      const key = state.keys.get(m[1]);
      if (!key || key.revoked) return err(404, "not_found");
      if (req.method === "DELETE") {
        key.revoked = true;
        return send(200, { ok: true, apiKeys: [] });
      }
      const createdResources = [...state.sandboxes.values()].filter((s) => s.createdBy === key.id).map((s) => ({ kind: "sandbox", id: s.id, name: s.name, state: s.state }));
      return send(200, { ok: true, type: "api_key.usage", id: key.id, createdResources });
    }

    // A session's box (src/runtime/jobs.ts createBox): its create first lists the sandboxes carrying its generation label.
    if (req.method === "GET" && path === "/sandboxes") {
      const [k, v] = (url.searchParams.get("label") ?? "").split("=");
      const sandboxes = [...state.sandboxes.values()].filter((s) => !k || s.labels?.[k] === v).map((s) => ({ id: s.id, state: s.state, labels: s.labels ?? {} }));
      return send(200, { ok: true, sandboxes, pageInfo: {} });
    }
    if (req.method === "POST" && path === "/sandboxes") {
      const k = req.headers["idempotency-key"];
      if (k && idem.has(k)) return send(202, { ok: true, sandbox: state.sandboxes.get(idem.get(k)) });
      const id = boxId();
      const sandbox = { id, name: body.name, state: "provisioning", labels: body.labels, body, usage: [] };
      state.sandboxes.set(id, sandbox);
      if (k) idem.set(k, id);
      setTimeout(() => sandbox.state === "provisioning" && (sandbox.state = "ready"), 300);
      return send(202, { ok: true, type: "sandbox.created", status: "provisioning", sandbox: { id, name: body.name, state: "provisioning" } });
    }
    if ((m = path.match(/^\/sandboxes\/([^/]+)(\/[a-z]+)?$/))) {
      const s = state.sandboxes.get(m[1]);
      if (!s) return err(404, "not_found");
      const action = m[2];
      if (req.method === "GET" && !action) return send(200, { id: s.id, name: s.name, state: s.state, sandbox: { id: s.id, state: s.state, labels: s.labels ?? {} } });
      // A session box's bridge check, update and start: every command succeeds and runs nothing (whoever drives the fake runs the bridge).
      if (req.method === "POST" && action === "/commands") return send(200, { ok: true, exitCode: 0, stdout: "", stderr: "" });
      if (req.method === "PUT" && action === "/files") return send(200, { ok: true });
      // The live desktop (core's desktopUrl): a stream URL with its token in the fragment, as Boat answers.
      // FAKE_BOAT_DESKTOP_URL: a page to show instead (the Computer tab frames it), for a look at the tab without Boat.
      if (req.method === "POST" && action === "/desktop")
        return send(200, { desktopUrl: process.env.FAKE_BOAT_DESKTOP_URL || `https://${s.id}-6080.on.boat.dev/stream?theme=${url.searchParams.get("theme")}#token=fake` });
      if (req.method === "DELETE" && !action) {
        if (req.headers["x-ascii-confirm-delete"] !== s.id) return err(409, "confirm_required");
        state.sandboxes.delete(s.id);
        return send(202, { ok: true, type: "sandbox.deleting", operation: { status: "pending" } });
      }
      if (req.method === "POST" && action === "/stop") {
        s.state = "archived";
        return send(202, { id: s.id, status: "archiving" });
      }
      if (req.method === "POST" && action === "/resume") {
        s.state = "provisioning";
        setTimeout(() => s.state === "provisioning" && (s.state = "ready"), 300);
        return send(202, { ok: true, type: "sandbox.resuming", status: "resuming", sandbox: { id: s.id, state: "provisioning" } });
      }
      if (req.method === "GET" && action === "/usage") {
        const since = Number(url.searchParams.get("since") ?? 0);
        const until = Number(url.searchParams.get("until") ?? Infinity);
        const seconds = s.usage.filter(([t]) => t >= since && t < until).reduce((a, [, sec]) => a + sec, 0);
        return send(200, { ok: true, type: "sandbox.usage", sandboxId: s.id, seconds, running: s.state === "running" });
      }
    }
    err(404, "not_found");
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve({ state, close: () => server.close() })));
}

import { describe, expect, it } from "vite-plus/test";
import { uiApp } from "../src/http/ui";
import { serveRelayed } from "../src/services/phoneLink";
import { remoteLocalAllowed, type Actor } from "../src/services/team";
import { fakeFetch, harness, NOW } from "./harness";

// Relayed requests carry the cloud's identity token; this server checks it against the cloud's JWKS and the org it is linked in, and
// lets only this computer's owner reach it: a cloud session's request to use it, or a local session's box.

const CLOUD = "https://cloud.test";
const ORG = "org_personal";

async function keypair(kid: string) {
  const k = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as unknown as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey("jwk", k.publicKey)) as { x?: string };
  const sign = async (claims: object) => {
    const enc = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const input = `${enc({ alg: "EdDSA", kid, typ: "JWT" })}.${enc(claims)}`;
    const sig = await crypto.subtle.sign({ name: "Ed25519" }, k.privateKey, new TextEncoder().encode(input));
    return `${input}.${Buffer.from(sig).toString("base64url")}`;
  };
  return { jwk: { kty: "OKP", crv: "Ed25519", x: jwk.x, kid, alg: "EdDSA" }, sign };
}

type Sent = { t: string; status?: number; data?: string };

async function setup() {
  const keys = [await keypair("k1")];
  const fetch = fakeFetch((url) => (url.pathname === "/api/auth/jwks" ? Response.json({ keys: keys.map((k) => k.jwk) }) : new Response("{}", { status: 404 })));
  const h = harness({ fetch, config: { cloudUrl: CLOUD } });
  const ui = uiApp(h.app);
  const exp = Math.floor(NOW / 1000) + 600;
  const token = (o: object = {}, k = keys[0]) => k.sign({ sub: "u_owner", name: "Olive", email: "olive@example.test", org: ORG, role: "owner", plan: "local", iss: CLOUD, aud: CLOUD, exp, ...o });
  const relay = async (method: string, path: string, actor?: string, body?: object) => {
    const sent: Sent[] = [];
    const headers: Record<string, string> = { "content-type": "application/json", ...(actor ? { "x-dorks-actor": actor } : {}) };
    const f = { t: "req" as const, id: "1", method, path, headers, ...(body ? { body: Buffer.from(JSON.stringify(body)).toString("base64") } : {}) };
    await serveRelayed(
      h.app,
      (r) => ui.fetch(r),
      f,
      (o) => void sent.push(o as Sent),
      new AbortController().signal,
    );
    const text = sent
      .filter((s) => s.t === "chunk")
      .map((s) => Buffer.from(s.data!, "base64").toString())
      .join("");
    return { status: sent.find((s) => s.t === "head")!.status, body: text ? JSON.parse(text) : null };
  };
  const setOrg = (org: string | null) => h.app.db.run("UPDATE settings SET cloud_org_id = ? WHERE id = 1", org);
  h.app.db.run("UPDATE settings SET cloud_owner = ? WHERE id = 1", JSON.stringify({ id: "u_owner", name: "Olive" }));
  setOrg(ORG);
  return { h, keys, fetch, token, relay, setOrg, exp };
}

/** A run id nobody started: admitted, the route answers 404; refused, the relay answers 403. */
const PROBE = "/api/local-access/remote/0b6c2f4e-8f43-4c5e-9d1a-2a7f3f1c9b10?waitMs=0";

describe("the relay", () => {
  it("lets only the computer's owner use it from a cloud session, and only while Agents can ask is on", async () => {
    const { h, token, relay } = await setup();
    const ask = { kind: "run", command: "echo from-the-mac", cwd: "/", reason: "check", allowed: true };
    const owner = await token();
    // Someone else in the org never reaches it; nor the owner on a sneaky path.
    expect((await relay("POST", "/api/local-access/remote", await token({ sub: "u_ada", role: "admin" }), ask)).status).toBe(403);
    expect((await relay("GET", "/api/local-access/remote/%2e%2e", owner)).status).toBe(403);
    expect((await relay("PUT", "/api/local-access", owner, { enabled: true })).status).toBe(403);
    // Not allowed by the session nor Always allow: the cloud must ask first.
    expect((await relay("POST", "/api/local-access/remote", owner, { ...ask, allowed: false })).body).toEqual({ status: "ask" });
    const started = await relay("POST", "/api/local-access/remote", owner, ask);
    expect(started.body).toMatchObject({ status: "running", via: "session" });
    let run = started.body as { status: string; output?: string };
    for (let i = 0; i < 100 && run.status === "running"; i++) {
      await new Promise((r) => setTimeout(r, 50));
      run = (await relay("GET", `/api/local-access/remote/${started.body.runId}?waitMs=0`, owner)).body;
    }
    expect(run).toMatchObject({ status: "done", exitCode: 0 });
    expect(run.output).toContain("from-the-mac");
    h.app.db.run("INSERT INTO meta (key, value) VALUES ('local_access', 'off') ON CONFLICT (key) DO UPDATE SET value = 'off'");
    expect((await relay("POST", "/api/local-access/remote", owner, ask)).body.error.code).toBe("forbidden");
  });

  it("reaches nothing else of this computer, and drives local sessions' boxes only with the methods the Worker uses", async () => {
    const { token, relay } = await setup();
    const owner = await token();
    for (const [m, p] of [
      ["GET", "/api/settings"],
      ["PUT", "/api/settings"],
      ["GET", "/api/me"],
      ["GET", "/api/live"],
      ["GET", "/api/cloud"],
      ["GET", "/api/cloud/account"],
      ["GET", "/api/cloud/orgs/o1/api/dorks"],
      ["GET", "/api/phone"],
      ["GET", "/api/local-access"],
      ["DELETE", "/api/local-access/sessions"],
    ])
      expect((await relay(m!, p!, owner)).status, `${m} ${p}`).toBe(403);
    const box = "/api/mac-boxes/0b6c2f4e-8f43-4c5e-9d1a-2a7f3f1c9b10";
    expect((await relay("POST", "/api/mac-boxes", await token({ sub: "u_ada", role: "admin" }), { id: box.slice(-36), env: { BRIDGE_SECRET: "s" } })).status).toBe(403);
    expect((await relay("GET", "/api/mac-boxes", owner)).status).toBe(403);
    expect((await relay("POST", `${box}/resume`, owner)).status).toBe(404);
    expect((await relay("DELETE", box, owner)).status).toBe(200);
  });

  it("checks the token's signature, expiry, issuer and organization", async () => {
    const { token, relay, setOrg, exp } = await setup();
    const stranger = await keypair("k1"); // same key id, another key: a forged token
    expect((await relay("GET", PROBE)).status).toBe(403); // no token at all
    expect((await relay("GET", PROBE, await token({}, stranger))).status).toBe(403);
    expect((await relay("GET", PROBE, await token({ exp: exp - 3600 }))).status).toBe(403);
    expect((await relay("GET", PROBE, await token({ aud: "https://elsewhere.test" }))).status).toBe(403);
    expect((await relay("GET", PROBE, await token({ iss: "https://elsewhere.test" }))).status).toBe(403);
    expect((await relay("GET", PROBE, await token({ org: "org_other" }))).body.error.message).toMatch(/another team/);
    expect((await relay("GET", PROBE, await token())).status).toBe(404);
    setOrg(null);
    expect((await relay("GET", PROBE, await token())).status).toBe(403); // a token, but no org to check it against
  });

  it("picks up a rotated signing key", async () => {
    const { h, keys, fetch, token, relay } = await setup();
    expect((await relay("GET", PROBE, await token())).status).toBe(404);
    keys.unshift(await keypair("k2"));
    const t2 = await token({}, keys[0]);
    // A key id the cache has not seen makes it fetch the keys again, at most every 30 s.
    const jwksCalls = () => fetch.calls.filter((c) => c.url === "/api/auth/jwks").length;
    expect((await relay("GET", PROBE, t2)).status).toBe(403);
    expect(jwksCalls()).toBe(1);
    h.clock.t += 31_000;
    expect((await relay("GET", PROBE, t2)).status).toBe(404);
    expect(jwksCalls()).toBe(2);
  });

  it("refuses escaped paths before matching them", async () => {
    const { h } = await setup();
    const owner: Actor = { kind: "member", member: { id: "u_owner", name: "Olive", email: "", org: ORG, role: "owner", plan: "local" } };
    expect(remoteLocalAllowed(h.app, owner, "POST", "/api/local-access/remote")).toBe(true);
    for (const [m, p] of [
      ["GET", "/api/local-access/remote/%2e%2e"],
      ["GET", "/api/local-access/remote/a%2fb"],
      ["GET", "/api/local-access//remote/x"],
      ["GET", "/api/local-access/remote/x%"], // malformed escape
      ["POST", "/api/mac-boxes/../local-access"],
    ])
      expect(remoteLocalAllowed(h.app, owner, m!, p!), `${m} ${p}`).toBe(false);
  });
});

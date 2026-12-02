// A stand-in for Neon's OAuth server (https://oauth2.neon.tech), for scripts/prodlike-setup-e2e.mjs: Neon grants OAuth clients to
// partners only, so the e2e proves Dorks' side of the flow (authorize with PKCE S256, code exchange with client_secret_basic,
// refresh) against this, and the access token it hands out is a real Neon API key (both are Bearer tokens to Neon's API). Point the
// Worker at it with NEON_OAUTH_URL (DEV=1 only).
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";

export function fakeNeonOAuth({ port = 8794, clientId, clientSecret, accessToken }) {
  const codes = new Map(); // code -> {challenge, redirectUri}
  const refreshes = new Set();
  const state = { authorizes: 0, exchanges: 0, refreshes: 0, revoked: 0, scopes: null };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://oauth");
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const form = new URLSearchParams(Buffer.concat(chunks).toString());
    const send = (status, body) => (res.writeHead(status, { "content-type": "application/json" }), res.end(JSON.stringify(body)));
    if (url.pathname === "/oauth2/auth") {
      const q = url.searchParams;
      if (q.get("client_id") !== clientId || q.get("response_type") !== "code" || q.get("code_challenge_method") !== "S256" || !q.get("code_challenge")) return send(400, { error: "invalid_request" });
      state.authorizes++;
      state.scopes = q.get("scope");
      const code = randomBytes(16).toString("hex");
      codes.set(code, { challenge: q.get("code_challenge"), redirectUri: q.get("redirect_uri") });
      const to = new URL(q.get("redirect_uri"));
      to.searchParams.set("code", code);
      to.searchParams.set("state", q.get("state"));
      res.writeHead(302, { location: to.href });
      return res.end();
    }
    const basic = Buffer.from(String(req.headers.authorization ?? "").replace(/^Basic /, ""), "base64").toString();
    const [id, secret] = basic.split(":").map(decodeURIComponent);
    if (id !== clientId || secret !== clientSecret) return send(401, { error: "invalid_client" });
    if (url.pathname === "/oauth2/token") {
      if (form.get("grant_type") === "authorization_code") {
        const c = codes.get(form.get("code"));
        codes.delete(form.get("code"));
        if (!c || c.redirectUri !== form.get("redirect_uri")) return send(400, { error: "invalid_grant" });
        if (
          createHash("sha256")
            .update(form.get("code_verifier") ?? "")
            .digest("base64url") !== c.challenge
        )
          return send(400, { error: "invalid_grant", error_description: "PKCE" });
        state.exchanges++;
      } else if (form.get("grant_type") === "refresh_token") {
        if (!refreshes.delete(form.get("refresh_token"))) return send(400, { error: "invalid_grant" });
        state.refreshes++;
      } else return send(400, { error: "unsupported_grant_type" });
      const refresh = randomBytes(16).toString("hex");
      refreshes.add(refresh);
      // A short life, so the e2e sees Dorks refresh it (the Worker refreshes a minute before expiry).
      return send(200, { access_token: accessToken, refresh_token: refresh, token_type: "bearer", expires_in: state.shortLived ? 30 : 3600 });
    }
    if (url.pathname === "/oauth2/revoke") {
      refreshes.delete(form.get("token"));
      state.revoked++;
      return send(200, {});
    }
    send(404, { error: "not_found" });
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve({ url: `http://127.0.0.1:${port}`, state, close: () => server.close() })));
}

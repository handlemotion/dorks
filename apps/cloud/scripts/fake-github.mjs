// A stand-in for GitHub, web and REST, for the Dorks GitHub App's whole round trip on a local Worker (the real App's private key is a
// production secret). It plays what github.com does for "Dorks Agents": the install page (pick an account's repositories), the
// App's OAuth authorize page, the installation's settings page (add or remove repositories), and the REST calls the Worker makes
// (app JWT -> installation, installation tokens, /installation/repositories, /user/installations). Point the Worker at it with
// GITHUB_WEB_URL and GITHUB_API_URL (both this server), and give the App any GITHUB_APP_ID, GITHUB_APP_SLUG, client id and secret and
// a throwaway private key (scripts/github-connect-e2e.mjs writes them).
//
//   node scripts/fake-github.mjs [--port 8832] [--cloud http://127.0.0.1:8787]
//
// Every page says it is a stand-in. Installing from it, then authorizing, ends at the Worker's /v1/github/setup and /v1/github/callback
// exactly as GitHub's redirects do.
import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";

const ACCOUNT = { login: "acme", type: "Organization" };
const USER = { id: 235, login: "ada", name: "Ada Lovelace", type: "User" };
const ALL_REPOS = ["acme/api", "acme/web", "acme/docs", "acme/mobile", "acme/infra"];

export function fakeGithub({ cloud, slug = "dorks-agents", installationId = 4711 } = {}) {
  // checksPermission: whether the installation approved the App's checks: write (an App permission change waits for each one).
  const st = {
    installed: false,
    repos: [],
    codes: new Map(),
    asked: [],
    checksPermission: true,
    checkRuns: [],
    administration: true,
    selection: "all",
    created: [],
    contents: {},
    refreshes: 0,
    userToken: "ghu_ada",
    userRefresh: "ghr_ada",
    userTtl: 28800,
  };
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const html = (res, title, body) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(title)}</title>
<style>body{font:14px -apple-system,system-ui,sans-serif;margin:0;background:#f6f8fa;color:#1f2328}header{background:#24292f;color:#fff;padding:12px 24px;display:flex;gap:12px;align-items:center}
header b{font-size:15px}.tag{font-size:11px;background:#9a6700;padding:2px 6px;border-radius:4px}main{max-width:560px;margin:32px auto;background:#fff;border:1px solid #d0d7de;border-radius:6px;padding:24px}
h1{font-size:20px;margin:0 0 8px}p{color:#59636e}label{display:block;padding:6px 0}button{background:#1f883d;color:#fff;border:0;border-radius:6px;padding:8px 16px;font-weight:600;font-size:14px;cursor:pointer}
.box{border:1px solid #d0d7de;border-radius:6px;padding:8px 12px;margin:12px 0}</style>
<header><b>GitHub</b><span class="tag">Local stand-in (scripts/fake-github.mjs)</span></header><main>${body}</main>`);
  };
  const repoBoxes = (checked) => ALL_REPOS.map((r) => `<label><input type="checkbox" name="repo" value="${esc(r)}"${checked.includes(r) ? " checked" : ""}> ${esc(r)}</label>`).join("");
  const redirect = (res, to) => (res.writeHead(302, { location: to }), res.end());
  const json = (res, status, v) => (res.writeHead(status, { "content-type": "application/json" }), res.end(JSON.stringify(v)));

  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    st.asked.push(`${req.method} ${url.pathname}`);
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const form = new URLSearchParams(body);
      const p = url.pathname;
      // ---- web
      if (req.method === "GET" && p === `/apps/${slug}/installations/new`) {
        const state = url.searchParams.get("state") ?? "";
        return html(
          res,
          "Install Dorks Agents",
          `<h1>Install Dorks Agents</h1><p>Install on your organization <b>${ACCOUNT.login}</b>. Choose the repositories Dorks may work in.</p>
<form method="post" action="/apps/${slug}/installations"><input type="hidden" name="state" value="${esc(state)}"><div class="box">${repoBoxes(st.installed ? st.repos : ALL_REPOS.slice(0, 3))}</div>
<button type="submit">${st.installed ? "Save" : "Install"}</button></form>`,
        );
      }
      if (req.method === "POST" && p === `/apps/${slug}/installations`) {
        st.installed = true;
        st.repos = form.getAll("repo").filter((r) => ALL_REPOS.includes(r));
        const to = new URL(`${cloud}/v1/github/setup`);
        to.searchParams.set("installation_id", String(installationId));
        to.searchParams.set("setup_action", "install");
        if (form.get("state")) to.searchParams.set("state", form.get("state"));
        return redirect(res, to.href);
      }
      if (req.method === "GET" && p === "/login/oauth/authorize") {
        const state = url.searchParams.get("state") ?? "";
        return html(
          res,
          "Authorize Dorks Agents",
          `<h1>Authorize Dorks Agents</h1><p>Dorks Agents by handlemotion wants to verify your GitHub identity and see which installations you can access.</p>
<form method="post" action="/login/oauth/authorize"><input type="hidden" name="state" value="${esc(state)}"><input type="hidden" name="challenge" value="${esc(url.searchParams.get("code_challenge") ?? "")}"><button type="submit">Authorize Dorks Agents</button></form>`,
        );
      }
      if (req.method === "POST" && p === "/login/oauth/authorize") {
        const code = "code_" + randomBytes(6).toString("hex");
        st.codes.set(code, form.get("challenge") || "");
        const to = new URL(`${cloud}/v1/github/callback`);
        to.searchParams.set("code", code);
        to.searchParams.set("state", form.get("state") ?? "");
        return redirect(res, to.href);
      }
      if (p === `/organizations/${ACCOUNT.login}/settings/installations/${installationId}`) {
        if (req.method === "POST") {
          st.repos = form.getAll("repo").filter((r) => ALL_REPOS.includes(r));
          return redirect(res, `${cloud}/v1/github/setup?installation_id=${installationId}&setup_action=update`);
        }
        return html(
          res,
          "Dorks Agents settings",
          `<h1>Dorks Agents</h1><p>Installed on <b>${ACCOUNT.login}</b>. Repository access:</p>
<form method="post"><div class="box">${repoBoxes(st.repos)}</div><button type="submit">Save</button></form>`,
        );
      }
      // ---- REST
      if (req.method === "POST" && p === "/login/oauth/access_token") {
        const grant = JSON.parse(body || "{}");
        if (grant.grant_type === "refresh_token") {
          if (grant.refresh_token !== st.userRefresh) return json(res, 200, { error: "bad_refresh_token" });
          st.refreshes++;
          st.userToken = `ghu_ada_${st.refreshes}`;
          st.userRefresh = `ghr_ada_${st.refreshes}`;
          return json(res, 200, { access_token: st.userToken, refresh_token: st.userRefresh, expires_in: 28800 });
        }
        const challenge = st.codes.get(grant.code);
        if (!st.codes.delete(grant.code)) return json(res, 200, { error: "bad_verification_code" });
        if (challenge) {
          if (
            createHash("sha256")
              .update(grant.code_verifier ?? "")
              .digest("base64url") !== challenge
          )
            return json(res, 200, { error: "bad_verification_code" });
          return json(res, 200, { access_token: st.userToken, refresh_token: st.userRefresh, expires_in: st.userTtl });
        }
        return json(res, 200, { access_token: "ghu_standin", token_type: "bearer" });
      }
      if (req.method === "GET" && p === "/user") {
        return req.headers.authorization === `Bearer ${st.userToken}` ? json(res, 200, USER) : json(res, 403, { message: "Requires user authorization" });
      }
      if (req.method === "GET" && p === `/users/${encodeURIComponent(slug + "[bot]")}`) {
        return json(res, 200, { id: 4712, login: slug + "[bot]", name: null, type: "Bot" });
      }
      if (req.method === "GET" && p === "/user/installations") {
        // The install's authorization is the member's own (PKCE, an expiring token); an older Worker's is the plain one.
        if (req.headers.authorization !== "Bearer ghu_standin" && req.headers.authorization !== `Bearer ${st.userToken}`) return json(res, 401, { message: "Bad credentials" });
        return json(res, 200, { total_count: st.installed ? 1 : 0, installations: st.installed ? [{ id: installationId }] : [] });
      }
      if (req.method === "GET" && p === `/app/installations/${installationId}`) {
        if (!req.headers.authorization?.startsWith("Bearer ey")) return json(res, 401, { message: "Bad credentials" });
        return json(res, 200, { id: installationId, account: ACCOUNT, suspended_at: null, repository_selection: st.selection });
      }
      if (req.method === "POST" && p === `/app/installations/${installationId}/access_tokens`) {
        if (!req.headers.authorization?.startsWith("Bearer ey")) return json(res, 401, { message: "Bad credentials" });
        return json(res, 201, { token: "ghs_standin", expires_at: new Date(Date.now() + 3600_000).toISOString() });
      }
      if (req.method === "GET" && p === "/installation/repositories") {
        if (req.headers.authorization !== "token ghs_standin") return json(res, 401, { message: "Bad credentials" });
        return json(res, 200, { total_count: st.repos.length, repositories: st.repos.map((full_name) => ({ full_name })) });
      }
      // Creating repositories (src/github/repoCreate.ts): the member's user token, and only once the App has Administration: write.
      const mk = req.method === "POST" && /^\/(?:user\/repos|orgs\/([^/]+)\/repos)$/.exec(p);
      if (mk) {
        if (req.headers.authorization !== `Bearer ${st.userToken}`) return json(res, 401, { message: "Bad credentials" });
        if (!st.administration) return json(res, 403, { message: "Resource not accessible by integration" });
        const b = JSON.parse(body || "{}");
        const owner = mk[1] ?? USER.login;
        const full_name = `${owner}/${b.name}`;
        if (st.created.some((r) => r.full_name === full_name)) return json(res, 422, { message: "Repository creation failed.", errors: [{ message: "name already exists on this account" }] });
        const repo = { id: 9100 + st.created.length, full_name, private: b.private !== false, auto_init: !!b.auto_init, html_url: `https://github.com/${full_name}` };
        st.created.push(repo);
        if (st.selection === "all") st.repos.push(full_name);
        return json(res, 201, repo);
      }
      const addRepo = req.method === "PUT" && /^\/user\/installations\/(\d+)\/repositories\/(\d+)$/.exec(p);
      if (addRepo) {
        const repo = st.created.find((r) => r.id === Number(addRepo[2]));
        if (req.headers.authorization !== `Bearer ${st.userToken}` || !repo) return json(res, 404, { message: "Not Found" });
        st.repos.push(repo.full_name);
        res.writeHead(204);
        return res.end();
      }
      const contents = /^\/repos\/([^/]+\/[^/]+)\/contents\/(.+)$/.exec(p);
      if (contents) {
        if (req.headers.authorization !== `Bearer ${st.userToken}`) return json(res, 401, { message: "Bad credentials" });
        const key = `${contents[1]}:${contents[2]}`;
        if (req.method === "GET") return key in st.contents ? json(res, 200, { name: contents[2] }) : json(res, 404, { message: "Not Found" });
        if (req.method === "PUT") return ((st.contents[key] = JSON.parse(body || "{}").content), json(res, 201, { content: { name: contents[2] } }));
      }
      // A repository as the authorized user sees it: push access to the installation's repositories.
      const repoRead = req.method === "GET" && /^\/repos\/([^/]+\/[^/]+)$/.exec(p);
      if (repoRead && req.headers.authorization === `Bearer ${st.userToken}`) {
        if (!st.repos.includes(repoRead[1])) return json(res, 404, { message: "Not Found" });
        return json(res, 200, { full_name: repoRead[1], permissions: { admin: false, push: st.userPush ?? true, pull: true } });
      }
      // Check runs (src/github/checks.ts): only with the installation's token, only once it approved checks: write.
      const cr = req.method === "POST" && /^\/repos\/([^/]+\/[^/]+)\/check-runs$/.exec(p);
      if (cr) {
        if (req.headers.authorization !== "token ghs_standin") return json(res, 401, { message: "Bad credentials" });
        if (!st.checksPermission) return json(res, 403, { message: "Resource not accessible by integration" });
        const b = JSON.parse(body || "{}");
        if (!b.name || !/^[0-9a-f]{40}$/.test(b.head_sha ?? "")) return json(res, 422, { message: "Validation Failed" });
        const id = 9000 + st.checkRuns.length + 1;
        const run = { id, repo: cr[1], ...b, html_url: `${cloud ?? "http://github.test"}/${cr[1]}/runs/${id}`.replace(/^https?:\/\/[^/]+/, "https://github.com") };
        st.checkRuns.push(run);
        return json(res, 201, { id, html_url: run.html_url, name: b.name, status: b.status, conclusion: b.conclusion });
      }
      const update = req.method === "PATCH" && /^\/repos\/([^/]+\/[^/]+)\/check-runs\/(\d+)$/.exec(p);
      if (update) {
        if (req.headers.authorization !== "token ghs_standin") return json(res, 401, { message: "Bad credentials" });
        if (!st.checksPermission) return json(res, 403, { message: "Resource not accessible by integration" });
        const run = st.checkRuns.find((r) => r.repo === update[1] && r.id === Number(update[2]));
        if (!run) return json(res, 404, { message: "Not Found" });
        Object.assign(run, JSON.parse(body || "{}"));
        return json(res, 200, run);
      }
      const list = req.method === "GET" && /^\/repos\/([^/]+\/[^/]+)\/commits\/([0-9a-f]{40})\/check-runs$/.exec(p);
      if (list) {
        const runs = st.checkRuns.filter((r) => r.repo === list[1] && r.head_sha === list[2]);
        return json(res, 200, { total_count: runs.length, check_runs: runs });
      }
      json(res, 404, { message: "Not Found" });
    });
  });
  return { server, state: st };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const arg = (name, fallback) => {
    const i = process.argv.indexOf(`--${name}`);
    return i > 0 ? process.argv[i + 1] : fallback;
  };
  const port = Number(arg("port", 8832));
  const { server } = fakeGithub({ cloud: arg("cloud", "http://127.0.0.1:8787").replace(/\/$/, "") });
  server.listen(port, "127.0.0.1", () => console.log(JSON.stringify({ ready: true, url: `http://127.0.0.1:${port}` })));
}

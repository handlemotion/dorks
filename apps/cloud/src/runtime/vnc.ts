// The Computer tab of a Mac worker (handlemotion/dorks docs/mac-workers.md, "Computer tab"): Namespace gives each macOS VM a VNC endpoint
// (ComputeService.GetVNCConfig: endpoint, username, password). The tab frames a page this Worker serves, `/v1/vnc/<ticket>`: noVNC in the
// browser, talking RFB over a WebSocket to `/v1/vnc/<ticket>/ws`, which this Worker pipes to the endpoint over TCP (cloudflare:sockets).
// The ticket is signed for one org's box and lives 10 minutes, like Boat's stream URLs: a bearer credential, never stored or logged.
// The VNC login is fetched by the page from `/v1/vnc/<ticket>/login` with the same ticket, so it is never in a URL.
import { Hono } from "hono";
import type { RuntimeEnv } from "./env";
import { instanceOf } from "@dorks/core/namespace";

const TTL_MS = 10 * 60_000;
const NOVNC = "https://cdn.jsdelivr.net/npm/@novnc/novnc@1.7.0/core/rfb.js";

type Ticket = { o: string; b: string; e: number };

const b64url = (s: string) => btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64url = (s: string) => atob(s.replace(/-/g, "+").replace(/_/g, "/"));

/** A fresh viewer URL for an org's Mac box. */
export async function vncViewerUrl(env: RuntimeEnv, orgId: string, boxId: string): Promise<string> {
  instanceOf(boxId);
  const { signUrlPart } = await import("./macRuntime");
  const payload = b64url(JSON.stringify({ o: orgId, b: boxId }));
  const { exp, sig } = await signUrlPart(env, "vnc", payload, TTL_MS);
  const origin = env.BETTER_AUTH_URL?.replace(/\/+$/, "") ?? "";
  return `${origin}/v1/vnc/${payload}.${exp}.${sig}`;
}

async function readTicket(env: RuntimeEnv, raw: string): Promise<Ticket | null> {
  const [payload, exp, sig] = raw.split(".");
  if (!payload || !exp || !sig) return null;
  const { verifyUrlPart } = await import("./macRuntime");
  if (!(await verifyUrlPart(env, "vnc", payload, Number(exp), sig))) return null;
  try {
    const t = JSON.parse(unb64url(payload)) as { o?: unknown; b?: unknown };
    return typeof t.o === "string" && typeof t.b === "string" ? { o: t.o, b: t.b, e: Number(exp) } : null;
  } catch {
    return null;
  }
}

/** The box must still be an awake Mac worker's current box: a ticket for a box that slept opens nothing. */
async function current(env: RuntimeEnv, t: Ticket) {
  const s = await env.DB.prepare("select id from runtime_sessions where org_id = ? and box_id = ? and deleting = 0 and archived = 0 and state in ('working', 'idle')")
    .bind(t.o, t.b)
    .first<{ id: string }>();
  return !!s;
}

/** "host:port", or a URL (tcp://, tls://, vnc://) with one; tls and port 443 go over TLS. */
export function vncTarget(endpoint: string): { hostname: string; port: number; tls: boolean } | null {
  const m = /^(?:(tcp|tls|vnc|vncs):\/\/)?([A-Za-z0-9.-]+):(\d{1,5})\/?$/.exec(endpoint.trim());
  if (!m) return null;
  const port = Number(m[3]);
  if (port < 1 || port > 65535) return null;
  return { hostname: m[2]!, port, tls: m[1] === "tls" || m[1] === "vncs" || port === 443 };
}

const page = () => `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Mac</title>
<style>html,body{margin:0;height:100%;background:#111;color:#ccc;font:13px system-ui}#s{position:fixed;inset:0}#m{position:fixed;inset:0;display:grid;place-items:center}</style>
</head><body><div id="m">Connecting to the Mac…</div><div id="s"></div>
<script type="module">
import RFB from "${NOVNC}";
const base = location.pathname.replace(/\\/$/, "");
const msg = (t) => { document.getElementById("m").textContent = t; };
const login = await fetch(base + "/login").then((r) => (r.ok ? r.json() : null)).catch(() => null);
if (!login) msg("This view has expired. Open the Computer tab again.");
else {
  const ws = (location.protocol === "https:" ? "wss://" : "ws://") + location.host + base + "/ws";
  const rfb = new RFB(document.getElementById("s"), ws, { credentials: { username: login.username, password: login.password } });
  rfb.scaleViewport = true;
  rfb.viewOnly = new URLSearchParams(location.hash.slice(1)).get("control") !== "1";
  rfb.addEventListener("connect", () => msg(""));
  rfb.addEventListener("disconnect", () => msg("The Mac's screen closed. It comes back when the worker is awake."));
  rfb.addEventListener("credentialsrequired", () => rfb.sendCredentials({ username: login.username, password: login.password }));
}
</script></body></html>`;

export const vncRoutes = new Hono<{ Bindings: Env }>();

vncRoutes.get("/v1/vnc/:ticket", async (c) => {
  const env = c.env as RuntimeEnv;
  const t = await readTicket(env, c.req.param("ticket"));
  if (!t) return c.text("This view has expired. Open the Computer tab again.", 403);
  return c.html(page(), 200, {
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    "content-security-policy": "default-src 'none'; script-src 'unsafe-inline' https://cdn.jsdelivr.net; connect-src 'self'; style-src 'unsafe-inline'; img-src data: blob:; worker-src blob:",
  });
});

vncRoutes.get("/v1/vnc/:ticket/login", async (c) => {
  const env = c.env as RuntimeEnv;
  const t = await readTicket(env, c.req.param("ticket"));
  if (!t || !(await current(env, t))) return c.json({ error: { code: "forbidden", message: "expired" } }, 403);
  const { macVncConfig } = await import("./macRuntime");
  const v = await macVncConfig(env, t.o, instanceOf(t.b)).catch(() => null);
  if (!v?.endpoint) return c.json({ error: { code: "failed", message: "The Mac has no screen to share yet." } }, 502);
  return c.json({ username: v.username ?? "", password: v.password ?? "" }, 200, { "cache-control": "no-store" });
});

vncRoutes.get("/v1/vnc/:ticket/ws", async (c) => {
  const env = c.env as RuntimeEnv;
  if (c.req.header("upgrade")?.toLowerCase() !== "websocket") return c.text("a WebSocket is expected", 426);
  const t = await readTicket(env, c.req.param("ticket"));
  if (!t || !(await current(env, t))) return c.text("expired", 403);
  const { macVncConfig } = await import("./macRuntime");
  const v = await macVncConfig(env, t.o, instanceOf(t.b)).catch(() => null);
  const target = v?.endpoint ? vncTarget(v.endpoint) : null;
  if (!target) return c.text("The Mac has no screen to share yet.", 502);
  const { connect } = await import("cloudflare:sockets");
  const socket = connect({ hostname: target.hostname, port: target.port }, { secureTransport: target.tls ? "on" : "off", allowHalfOpen: false });
  const pair = new WebSocketPair();
  const [client, server] = [pair[0], pair[1]];
  server.accept();
  const writer = socket.writable.getWriter();
  const close = () => {
    try {
      server.close();
    } catch {}
    socket.close().catch(() => {});
  };
  server.addEventListener("message", (e) => {
    const data = typeof e.data === "string" ? new TextEncoder().encode(e.data) : new Uint8Array(e.data as ArrayBuffer);
    writer.write(data).catch(close);
  });
  server.addEventListener("close", close);
  server.addEventListener("error", close);
  // Ends with the ticket: a view outlives it by at most this, then the tab asks for a new one.
  const until = setTimeout(close, Math.max(0, t.e - Date.now()) + 50 * 60_000);
  socket.readable
    .pipeTo(new WritableStream({ write: (chunk) => server.send(chunk), close, abort: close }))
    .catch(close)
    .finally(() => clearTimeout(until));
  return new Response(null, { status: 101, webSocket: client });
});

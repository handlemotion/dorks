import { DurableObject } from "cloudflare:workers";
import { Buffer } from "node:buffer";
import { fail } from "./util";

/**
 * One per Mac (`idFromName(macId)`). Holds the Mac's WebSocket (hibernatable) and multiplexes phone requests over it,
 * per the link protocol in handlemotion/dorks docs/mobile.md.
 *
 * `pending` lives in memory only. That is enough: a request is pending only while the phone's HTTP request is open,
 * and an open request keeps this object awake. The object hibernates only when nothing is in flight, so a wake-up
 * never finds a request it has forgotten; frames for unknown ids (a cancel that crossed an end) are dropped.
 */

const MAX_IN_FLIGHT = 64;
/** Statuses whose response must have no body. */
const NULL_BODY = new Set([204, 205, 304]);
const MAX_BODY = 10 * 1024 * 1024;
const HEAD_TIMEOUT_MS = 30_000;
const SILENT_MS = 70_000;
const SWEEP_MS = 35_000;
const PING = JSON.stringify({ t: "ping" });
const PONG = JSON.stringify({ t: "pong" });

type MacFrame = { t: "head"; id: string; status: number; headers?: Record<string, string> } | { t: "chunk"; id: string; data: string } | { t: "end"; id: string } | { t: "ping" } | { t: "pong" };

type Attachment = { macId: string; connectedAt: number; pingAt?: number };

type Pending = {
  ws: WebSocket;
  stream?: ReadableStreamDefaultController<Uint8Array>;
  timer?: ReturnType<typeof setTimeout>;
  respond?: (res: Response) => void;
};

export const macRelay = (env: Env, macId: string) => env.MAC_RELAY.get(env.MAC_RELAY.idFromName(macId));

/** Revokes a Mac's token and closes its socket with 4401. */
export async function revokeMac(env: Env, macId: string) {
  await env.DB.prepare("update macs set revoked_at = ? where id = ? and revoked_at is null").bind(Date.now(), macId).run();
  await macRelay(env, macId).revoke();
}

const offline = () => fail(503, "offline", "The Mac is not connected. Open Dorks on the Mac and keep it awake.");

export class MacRelay extends DurableObject<Env> {
  private pending = new Map<string, Pending>();
  /** Requests past the in-flight check that are still reading their body. */
  private reading = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Answered by the runtime without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
  }

  async fetch(req: Request): Promise<Response> {
    const macId = req.headers.get("x-mac-id");
    if (req.headers.get("upgrade")?.toLowerCase() === "websocket" && macId) return this.attach(macId);
    const path = req.headers.get("x-relay-path");
    if (path) return this.relay(req, path);
    return fail(404, "not_found", "Not found");
  }

  /** Whether a Mac socket is connected. */
  online() {
    return this.socket() !== undefined;
  }

  /** The Mac's token was revoked: close its socket with 4401 so it unpairs. */
  revoke() {
    for (const ws of this.ctx.getWebSockets()) ws.close(4401, "revoked");
    this.failAll();
  }

  private socket() {
    return this.ctx.getWebSockets().find((ws) => ws.readyState === WebSocket.OPEN);
  }

  private async attach(macId: string) {
    // One socket per Mac: a newer one replaces the older.
    for (const old of this.ctx.getWebSockets()) old.close(4000, "replaced");
    this.failAll();
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ macId, connectedAt: Date.now() } satisfies Attachment);
    await this.touch(macId);
    await this.ctx.storage.setAlarm(Date.now() + SWEEP_MS);
    return new Response(null, { status: 101, webSocket: client });
  }

  private async relay(req: Request, path: string): Promise<Response> {
    const ws = this.socket();
    if (!ws) return offline();
    // Requests still uploading their body count toward the limit too, so concurrent uploads cannot pass it.
    if (this.pending.size + this.reading >= MAX_IN_FLIGHT) return fail(429, "limit", "Too many requests in flight to this Mac");
    if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) return fail(413, "invalid", "Body over 10 MB");
    let raw: ArrayBuffer | undefined;
    this.reading++;
    try {
      raw = req.body ? await req.arrayBuffer() : undefined;
    } finally {
      this.reading--;
    }
    if (raw && raw.byteLength > MAX_BODY) return fail(413, "invalid", "Body over 10 MB");

    const id = crypto.randomUUID();
    const headers: Record<string, string> = {};
    // x-dorks-actor: the relay's signed JWT for the user, which the server verifies against the JWKS.
    for (const name of ["content-type", "accept", "x-dorks-actor"]) {
      const value = req.headers.get(name);
      if (value) headers[name] = value;
    }
    const body = raw?.byteLength ? Buffer.from(raw).toString("base64") : undefined;

    return new Promise<Response>((resolve) => {
      const entry: Pending = { ws, respond: resolve };
      this.pending.set(id, entry);
      const isLive = new URL(path, "http://mac").pathname === "/api/live";
      if (!isLive) {
        entry.timer = setTimeout(() => {
          this.cancel(id);
          resolve(fail(504, "timeout", "The Mac did not answer in time"));
        }, HEAD_TIMEOUT_MS);
      }
      req.signal.addEventListener("abort", () => this.cancel(id));
      ws.send(JSON.stringify({ t: "req", id, method: req.method, path, headers, body }));
    });
  }

  /** The phone went away (or timed out): forget the request and tell the Mac to abort it. */
  private cancel(id: string) {
    const entry = this.pending.get(id);
    if (!entry) return;
    this.finish(id);
    try {
      entry.ws.send(JSON.stringify({ t: "cancel", id }));
    } catch {
      // The socket closed in the meantime.
    }
  }

  private finish(id: string) {
    const entry = this.pending.get(id);
    if (entry?.timer) clearTimeout(entry.timer);
    this.pending.delete(id);
    return entry;
  }

  /** Ends every request in flight: 503 before its head, a broken stream after. */
  private failAll(ws?: WebSocket) {
    for (const [id, entry] of this.pending) {
      if (ws && entry.ws !== ws) continue;
      this.finish(id);
      if (entry.respond) entry.respond(offline());
      else entry.stream?.error(new Error("Mac disconnected"));
    }
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    if (typeof message !== "string") return;
    let frame: MacFrame;
    try {
      frame = JSON.parse(message);
    } catch {
      return;
    }
    if (frame.t === "ping") {
      // A ping the auto-response did not match byte for byte.
      ws.serializeAttachment({ ...(ws.deserializeAttachment() as Attachment), pingAt: Date.now() });
      ws.send(PONG);
      return;
    }
    if (frame.t === "pong") return;
    const entry = this.pending.get(frame.id);
    if (!entry || entry.ws !== ws) return;

    if (frame.t === "head") {
      if (entry.timer) clearTimeout(entry.timer);
      entry.timer = undefined;
      const respond = entry.respond!;
      entry.respond = undefined;
      const contentType = frame.headers?.["content-type"] ?? frame.headers?.["Content-Type"];
      const headers = new Headers({ "cache-control": "no-store, no-transform" });
      if (contentType) headers.set("content-type", contentType);
      if (!(frame.status >= 200 && frame.status <= 599)) {
        this.cancel(frame.id);
        return respond(fail(502, "bad_gateway", "The Mac answered with an invalid status"));
      }
      // A bodyless status cannot carry a stream (the constructor throws); its "end" frame then only clears the entry.
      if (NULL_BODY.has(frame.status)) {
        this.finish(frame.id);
        return respond(new Response(null, { status: frame.status, headers }));
      }
      const id = frame.id;
      const stream = new ReadableStream<Uint8Array>({
        start: (controller) => {
          entry.stream = controller;
        },
        cancel: () => this.cancel(id),
      });
      respond(new Response(stream, { status: frame.status, headers }));
    } else if (frame.t === "chunk") {
      entry.stream?.enqueue(new Uint8Array(Buffer.from(frame.data, "base64")));
    } else if (frame.t === "end") {
      this.finish(frame.id);
      if (entry.respond) entry.respond(fail(502, "bad_gateway", "The Mac ended the response without a head"));
      else entry.stream?.close();
    }
  }

  async webSocketClose(ws: WebSocket, code: number) {
    // Completes the close handshake where the runtime has not already (it ignores a second close).
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code, "bye");
    } catch {}
    this.failAll(ws);
    const { macId } = ws.deserializeAttachment() as Attachment;
    await this.touch(macId);
  }

  async webSocketError(ws: WebSocket) {
    await this.webSocketClose(ws, 1011);
  }

  /** Drops a socket silent for 70 s (the Mac pings every 25 s) and records when the Mac was last seen. */
  async alarm() {
    const now = Date.now();
    for (const ws of this.ctx.getWebSockets()) {
      const { macId, connectedAt, pingAt } = ws.deserializeAttachment() as Attachment;
      const last = Math.max(connectedAt, pingAt ?? 0, this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? 0);
      if (now - last > SILENT_MS) {
        ws.close(4008, "silent");
        this.failAll(ws);
      } else {
        await this.touch(macId);
      }
    }
    if (this.socket()) await this.ctx.storage.setAlarm(now + SWEEP_MS);
  }

  private touch(macId: string) {
    return this.env.DB.prepare("update macs set last_seen_at = ? where id = ?").bind(Date.now(), macId).run();
  }
}

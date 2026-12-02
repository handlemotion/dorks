import { fromByteArray, toByteArray } from "base64-js";
import type { ThreadRequest, ThreadResponse } from "./threadProtocol";

type FetchRequest = Extract<ThreadRequest, { kind: "fetch" }>;

export function threadNetwork(baseUrl: string, realtimeUrl: string | undefined, token: string, emit: (response: ThreadResponse) => void, fetch: typeof globalThis.fetch) {
  const active = new Map<number, AbortController>();
  const api = new URL(`${baseUrl}/api/`);
  const realtime = realtimeUrl && new URL(`${realtimeUrl}/`);
  const under = (url: URL, root: URL) => url.origin === root.origin && url.pathname.startsWith(root.pathname);
  const methods = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
  const organizationDetail = api.pathname + "cloud/auth/organization/get-full-organization";
  const orgId = decodeURIComponent(new URL(baseUrl).pathname.split("/").at(-1) ?? "");

  function cancel(id: number) {
    const request = active.get(id);
    active.delete(id);
    request?.abort();
  }

  function requestInit(req: FetchRequest) {
    const url = new URL(req.url);
    const workspace = under(url, api) || (realtime && under(url, realtime));
    // s2 grants have their own stream-scoped token. Never send the account credential to s2 or follow redirects.
    const stream = req.method === "GET" && isStreamUrl(url);
    if ((!workspace && !stream) || !methods.has(req.method) || url.username || url.password || (req.body?.length ?? 0) > 15_000_000) throw new Error("Invalid thread request");

    const headers = new Headers();
    for (const key of ["accept", "content-type", "s2-encryption-key", "s2-format"]) {
      const value = req.headers[key];
      if (typeof value === "string") headers.set(key, value);
    }
    headers.set("authorization", workspace ? `Bearer ${token}` : (req.headers.authorization ?? ""));
    // The desktop's account endpoint proxies this selected organization's member list through the companion.
    if (workspace && url.pathname === organizationDetail && req.method === "GET" && url.searchParams.get("organizationId") === orgId) {
      url.pathname = "/api/auth/organization/get-full-organization";
    }
    return { url, headers, body: bodyOf(req) };
  }

  async function run(req: FetchRequest) {
    if (!Number.isSafeInteger(req.id) || active.has(req.id)) return;
    const abort = new AbortController();
    const send = (res: ThreadResponse) => {
      if (active.get(req.id) === abort) emit(res);
    };
    active.set(req.id, abort);
    try {
      const { url, headers, body } = requestInit(req);
      const response = await fetch(url.href, { method: req.method, headers, body, redirect: "error", signal: abort.signal });
      await forwardResponse(response, req.id, headers.get("accept") === "text/event-stream", send);
    } catch {
      send({ kind: "error", id: req.id });
    } finally {
      if (active.get(req.id) === abort) active.delete(req.id);
    }
  }

  return {
    run,
    cancel,
    reset: () => {
      for (const id of active.keys()) cancel(id);
    },
  };
}

function bodyOf(req: FetchRequest) {
  if (!req.binary || !req.body) return req.body;
  return toByteArray(req.body).buffer as ArrayBuffer;
}

async function forwardResponse(response: Response, id: number, stream: boolean, send: (response: ThreadResponse) => void) {
  const contentType = response.headers.get("content-type") ?? undefined;
  send({ kind: "head", id, status: response.status, contentType });
  if (response.ok && stream && response.body) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    for (;;) {
      const { value, done } = await reader.read();
      const text = decoder.decode(value, { stream: !done });
      if (text) send({ kind: "chunk", id, text });
      if (done) break;
    }
  } else if (contentType?.startsWith("image/")) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    send({ kind: "chunk", id, text: fromByteArray(bytes), binary: true });
  } else {
    const text = await response.text();
    if (text) send({ kind: "chunk", id, text });
  }
  send({ kind: "end", id });
}

function isStreamUrl(url: URL) {
  return url.protocol === "https:" && url.hostname.endsWith(".s2.dev") && !url.port;
}

import { fromByteArray, toByteArray } from "base64-js";
import { AppState } from "react-native";
import { INITIAL_THREAD_PAGE_SIZE, type ThreadRequest, type ThreadResponse } from "./threadProtocol";

type FetchRequest = Extract<ThreadRequest, { kind: "fetch" }>;

/** `onFirstPage`: a session's newest page as the thread read it (its body), for the app to keep (threadPages). */
export function threadNetwork(
  baseUrl: string,
  realtimeUrl: string | undefined,
  token: string | (() => string),
  emit: (response: ThreadResponse) => void,
  fetch: typeof globalThis.fetch,
  onFirstPage?: (session: string, body: string) => void,
) {
  const getToken = typeof token === "function" ? token : () => token;
  const active = new Map<number, AbortController>();
  const api = new URL(`${baseUrl}/api/`);
  const realtime = realtimeUrl && new URL(`${realtimeUrl}/`);
  const under = (url: URL, root: URL) => url.origin === root.origin && url.pathname.startsWith(root.pathname);
  const methods = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
  const organizationDetail = api.pathname + "cloud/auth/organization/get-full-organization";
  const orgId = decodeURIComponent(new URL(baseUrl).pathname.split("/").at(-1) ?? "");
  /** The session whose newest page `url` reads (the first read of its thread), if it is one. */
  const firstPageOf = (url: URL) => {
    const prefix = `${api.pathname}dorks/`;
    if (url.origin !== api.origin || url.search !== `?limit=${INITIAL_THREAD_PAGE_SIZE}` || !url.pathname.startsWith(prefix) || !url.pathname.endsWith("/events")) return;
    const id = url.pathname.slice(prefix.length, -"/events".length);
    return id && !id.includes("/") ? decodeURIComponent(id) : undefined;
  };
  type Warm = { abort: AbortController; response: Promise<Response | undefined> };
  const warmed = new Map<string, Warm>();

  /**
   * Overlaps the first REST reads (the session's row and its newest page) with WKWebView startup, so the thread finds them in flight.
   * Only its matching request can take a response.
   */
  function prefetch(session: string) {
    drop();
    const dork = new URL(`dorks/${encodeURIComponent(session)}`, api).href;
    for (const url of [dork, `${dork}/events?limit=${INITIAL_THREAD_PAGE_SIZE}`]) {
      const abort = new AbortController();
      const timeout = setTimeout(() => abort.abort(), 15_000);
      abort.signal.addEventListener("abort", () => clearTimeout(timeout), { once: true });
      const response = fetch(url, { headers: { authorization: `Bearer ${getToken()}` }, redirect: "error", signal: abort.signal }).catch(() => undefined);
      warmed.set(url, { abort, response });
    }
  }

  function drop() {
    for (const warm of warmed.values()) warm.abort.abort();
    warmed.clear();
  }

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
    headers.set("authorization", workspace ? `Bearer ${getToken()}` : (req.headers.authorization ?? ""));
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
    let warm: Warm | undefined;
    try {
      const { url, headers, body } = requestInit(req);
      if (req.method === "GET" && body === undefined && !headers.has("accept")) warm = warmed.get(url.href);
      if (warm) {
        warmed.delete(url.href);
        abort.signal.addEventListener("abort", () => warm?.abort.abort(), { once: true });
      }
      const cached = warm && !warm.abort.signal.aborted ? await warm.response : undefined;
      if (abort.signal.aborted) return;
      const response = cached ?? (await fetchWithRetry(fetch, url.href, { method: req.method, headers, body, redirect: "error", signal: abort.signal }, canRetry(req, url)));
      const text = await forwardResponse(response, req.id, headers.get("accept") === "text/event-stream", send);
      const session = response.ok && text !== undefined ? firstPageOf(url) : undefined;
      if (session !== undefined) onFirstPage?.(session, text!);
    } catch {
      send({ kind: "error", id: req.id });
    } finally {
      warm?.abort.abort();
      if (active.get(req.id) === abort) active.delete(req.id);
    }
  }

  return {
    prefetch,
    run,
    cancel,
    reset: (notify = false) => {
      drop();
      for (const id of active.keys()) {
        cancel(id);
        if (notify) emit({ kind: "error", id });
      }
    },
  };
}

function bodyOf(req: FetchRequest) {
  if (!req.binary || !req.body) return req.body;
  return toByteArray(req.body).buffer as ArrayBuffer;
}

/** Returns the body when it was read as text. */
async function forwardResponse(response: Response, id: number, stream: boolean, send: (response: ThreadResponse) => void) {
  let body: string | undefined;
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
    body = await response.text();
    if (body) send({ kind: "chunk", id, text: body });
  }
  send({ kind: "end", id });
  return body;
}

function isStreamUrl(url: URL) {
  return url.protocol === "https:" && url.hostname.endsWith(".s2.dev") && !url.port;
}

/** Retries once on transient transport errors (e.g. iOS stale HTTP/2 keep-alive drop -1005) for safe/idempotent requests. */
function canRetry(req: FetchRequest, url: URL): boolean {
  if (req.method === "GET") return !isStreamUrl(url);
  if (req.method !== "POST") return false;
  if (/\/dorks\/[^/]+\/(messages|read|viewing|interrupt)$/.test(url.pathname)) return true;
  return false;
}

async function waitUntilActive(signal?: AbortSignal): Promise<void> {
  if (AppState.currentState === "active") return;
  await new Promise<void>((resolve) => {
    const done = () => {
      sub.remove();
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const sub = AppState.addEventListener("change", (next) => {
      if (next === "active") done();
    });
    signal?.addEventListener("abort", done, { once: true });
  });
}

async function fetchWithRetry(fetchFn: typeof globalThis.fetch, url: string, init: RequestInit, retryable: boolean): Promise<Response> {
  const delays = retryable ? [200, 800] : [];
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetchFn(url, init);
    } catch (err) {
      if (attempt >= delays.length || init.signal?.aborted) throw err;
      if (AppState.currentState !== "active") {
        await waitUntilActive(init.signal ?? undefined);
      } else {
        await new Promise((r) => setTimeout(r, delays[attempt]));
      }
      if (init.signal?.aborted) throw err;
    }
  }
}

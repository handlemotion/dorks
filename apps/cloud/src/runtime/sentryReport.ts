/**
 * Errors the cloud Worker reports to Sentry without an SDK: one event per call, as a Sentry envelope POSTed to the DSN's project
 * (https://develop.sentry.dev/sdk/envelopes/). For failures nothing else sees, such as Pi's `onReport` in a pi dork's brain (brain.ts):
 * a task that kept crashing, a hook that threw, a storage reset. `SENTRY_DSN` unset (or not a DSN): the error is only logged. In
 * development (DEV or SENTRY_SPOTLIGHT, src/spotlight.ts) the same envelope also goes to Sentry Local's receiver.
 */
import { spotlightUrl } from "../spotlight";

export type SentryEnv = { SENTRY_DSN?: string; SENTRY_ENVIRONMENT?: string; DEV?: string; SENTRY_SPOTLIGHT?: string };

type Dsn = { url: string; key: string; dsn: string };

/** https://<key>@<host>/<project> → the envelope endpoint and the public key; null for anything else. */
export function parseDsn(dsn: string | undefined): Dsn | null {
  if (!dsn) return null;
  try {
    const u = new URL(dsn.trim());
    const project = u.pathname.split("/").filter(Boolean).at(-1);
    if (!u.username || !project || !/^\d+$/.test(project) || (u.protocol !== "https:" && u.protocol !== "http:")) return null;
    const prefix = u.pathname.slice(0, u.pathname.lastIndexOf("/" + project));
    return { url: `${u.protocol}//${u.host}${prefix}/api/${project}/envelope/`, key: u.username, dsn: dsn.trim() };
  } catch {
    return null;
  }
}

/** An exception as Sentry's event shows it: type, message, and the stack frames V8 printed. */
function exception(error: unknown) {
  const e = error instanceof Error ? error : new Error(typeof error === "string" ? error : (JSON.stringify(error) ?? String(error)));
  const frames = (e.stack ?? "")
    .split("\n")
    .slice(1)
    .flatMap((line) => {
      const m = /at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/.exec(line.trim());
      return m ? [{ function: m[1] ?? "?", filename: m[2], lineno: Number(m[3]), colno: Number(m[4]), in_app: !m[2]!.includes("node_modules") }] : [];
    })
    .reverse(); // Sentry lists the outermost frame first
  return { type: e.name || "Error", value: e.message.slice(0, 8000), ...(frames.length ? { stacktrace: { frames } } : {}) };
}

/**
 * Sends `error` with `tags` (short strings Sentry indexes) and `extra` (anything JSON). Never throws: a report that cannot be sent is
 * logged and dropped. Resolves once Sentry answered, so a Durable Object can hand it to `ctx.waitUntil`.
 */
export async function reportError(
  env: SentryEnv,
  error: unknown,
  info: { message?: string; tags?: Record<string, string | undefined>; extra?: Record<string, unknown> } = {},
  f: typeof fetch = fetch,
): Promise<void> {
  const dsn = parseDsn(env.SENTRY_DSN);
  const local = spotlightUrl(env);
  const ex = exception(error);
  console.error("report:", info.message ?? ex.type, ex.value.slice(0, 300));
  if (!dsn && !local) return;
  const eventId = crypto.randomUUID().replaceAll("-", "");
  const tags = Object.fromEntries(Object.entries(info.tags ?? {}).filter((e): e is [string, string] => typeof e[1] === "string"));
  const event = {
    event_id: eventId,
    timestamp: Date.now() / 1000,
    platform: "javascript",
    level: "error",
    logger: "dorks-cloud",
    environment: env.SENTRY_ENVIRONMENT || (env.DEV ? "development" : "production"),
    ...(info.message ? { message: { formatted: info.message } } : {}),
    exception: { values: [ex] },
    tags,
    extra: info.extra ?? {},
  };
  const body = (dsn?: Dsn) =>
    [JSON.stringify({ event_id: eventId, sent_at: new Date().toISOString(), ...(dsn ? { dsn: dsn.dsn } : {}) }), JSON.stringify({ type: "event" }), JSON.stringify(event)].join("\n");
  const send = async (url: string, headers: Record<string, string>, what: string, envelope: string) => {
    try {
      const res = await f(url, { method: "POST", headers: { "content-type": "application/x-sentry-envelope", ...headers }, body: envelope, signal: AbortSignal.timeout(10_000) });
      if (!res.ok) console.error(`report: ${what} answered`, res.status);
    } catch (e) {
      console.error(`report: ${what} unreachable`, e instanceof Error ? e.message : e);
    }
  };
  await Promise.all([
    dsn && send(dsn.url, { "x-sentry-auth": `Sentry sentry_version=7, sentry_client=dorks-cloud/1, sentry_key=${dsn.key}` }, "Sentry", body(dsn)),
    local && send(local, {}, "Sentry Local", body()),
  ]);
}

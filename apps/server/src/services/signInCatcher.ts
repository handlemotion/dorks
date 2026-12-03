import { createServer, type Server } from "node:http";

// Agent CLI sign-ins that run in a cloud sandbox (Antigravity's Google sign-in, Codex's ChatGPT one, Devin's; dorks-cloud
// src/runtime/antigravity.ts, codex.ts, devinSignIn.ts) end on the CLI's loopback redirect (`http://localhost:<port>/…?code&state`),
// which only the sandbox listens on, so the browser lands on a page that cannot load. The Mac's browser opens that consent page on
// this computer, so this server listens on the redirect's port here while the sign-in waits: when the browser arrives, it hands the
// address to the Worker's finish route (what the pasted address does), and the browser shows the outcome. The paste stays for a
// browser on another computer, or a port something else holds here.

/** The sign-in routes of an org the Worker runs, as `forwardOrg` sees them, and where each response carries the consent page. */
const SIGN_INS: Record<string, (body: Record<string, unknown> | null) => unknown> = {
  "api/antigravity/sign-in": (b) => (b?.antigravitySignIn as { url?: unknown } | null | undefined)?.url,
  "api/codex/sign-in": (b) => (b?.codexSignIn as { url?: unknown } | null | undefined)?.url,
  "api/devin/sign-in": (b) => b?.url,
};

/** As long as the Worker keeps a sign-in waiting (15 minutes), and no longer. */
const WAIT_MS = 15 * 60_000;

interface Catch {
  servers: Server[];
  timer: ReturnType<typeof setTimeout>;
}

/** The listeners waiting, by port: one sign-in per port, a newer one replaces it. */
const waiting = new Map<number, Catch>();

function stop(port: number, c: Catch) {
  clearTimeout(c.timer);
  for (const s of c.servers) s.close();
  if (waiting.get(port) === c) waiting.delete(port);
}

/** The redirect a consent page names, when it is a CLI's loopback listener: `http://localhost|127.0.0.1:<port>/<path>`. */
export function loopbackRedirect(consent: string): { origin: string; port: number; path: string; state: string | null } | null {
  let page: URL;
  let redirect: URL;
  try {
    page = new URL(consent);
    redirect = new URL(page.searchParams.get("redirect_uri") ?? "");
  } catch {
    return null;
  }
  const port = Number(redirect.port);
  if (page.protocol !== "https:" || redirect.protocol !== "http:" || !["localhost", "127.0.0.1"].includes(redirect.hostname) || !Number.isInteger(port) || port < 1024) return null;
  return { origin: redirect.origin, port, path: redirect.pathname, state: page.searchParams.get("state") };
}

const escape = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

function page(title: string, text: string) {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escape(title)}</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#fafafa;color:#171717;font:15px/1.5 -apple-system,BlinkMacSystemFont,system-ui,sans-serif}
@media (prefers-color-scheme:dark){body{background:#171717;color:#f5f5f5}p{color:#a3a3a3!important}}main{max-width:26rem;padding:2rem}h1{font-size:17px;font-weight:600;margin:0 0 .25rem}p{margin:0;color:#737373}</style>
</head><body><main><h1>${escape(title)}</h1><p>${escape(text)}</p></main></body></html>`;
}

const html = (status: number, title: string, text: string) => new Response(page(title, text), { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });

/** The Worker's refusal, as its message. */
async function reason(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error?: { message?: unknown }; message?: unknown } | null;
  const m = body?.error?.message ?? body?.message;
  return typeof m === "string" && m ? m.slice(0, 300) : `Dorks Cloud refused the sign-in (${res.status}).`;
}

/**
 * After `forwardOrg` relayed the start of a CLI sign-in (`rest`, e.g. `api/antigravity/sign-in`): listens on the consent page's loopback
 * redirect here, if it names one, and finishes the sign-in through `finish` (the Worker's `…/sign-in/finish`, as the account) when the
 * browser arrives. Never fails the start: without a listener the paste still works.
 */
export async function catchSignIn(rest: string, res: Response, finish: (url: string) => Promise<Response>): Promise<void> {
  const consentOf = SIGN_INS[rest];
  if (!consentOf || !res.ok) return;
  const consent = consentOf(
    (await res
      .clone()
      .json()
      .catch(() => null)) as Record<string, unknown> | null,
  );
  const redirect = typeof consent === "string" ? loopbackRedirect(consent) : null;
  if (!redirect) return;
  const { origin, port, path, state } = redirect;
  const old = waiting.get(port);
  if (old) stop(port, old);

  let done = false;
  const handle = async (url: URL): Promise<Response> => {
    if (url.pathname !== path) return html(404, "Not found", "This address belongs to a Dorks sign-in.");
    if (done) return html(200, "Already handled", "This sign-in was already sent to Dorks. You can close this tab.");
    if (state !== null && url.searchParams.get("state") !== state) return html(400, "Sign-in did not match", "This page is from an older sign-in. Go back to Dorks and press Sign in again.");
    if (url.searchParams.get("error") || !url.searchParams.get("code")) {
      done = true;
      setTimeout(() => stop(port, entry), 1000);
      return html(400, "Sign-in was not approved", "Go back to Dorks and press Try again.");
    }
    done = true;
    try {
      const out = await finish(`${origin}${url.pathname}${url.search}`);
      if (!out.ok) return html(502, "Sign-in did not finish", await reason(out));
      return html(200, "You’re signed in", "You can close this tab and go back to Dorks.");
    } catch (e) {
      return html(502, "Sign-in did not finish", e instanceof Error ? e.message : "Dorks could not reach Dorks Cloud.");
    } finally {
      setTimeout(() => stop(port, entry), 1000);
    }
  };

  const servers: Server[] = [];
  const entry: Catch = { servers, timer: setTimeout(() => stop(port, entry), WAIT_MS) };
  (entry.timer as { unref?: () => void }).unref?.();
  waiting.set(port, entry);
  // `localhost` resolves to ::1 or 127.0.0.1 depending on the browser: listen on both, either one is enough.
  for (const host of ["127.0.0.1", "::1"]) {
    const server = createServer((req, reply) => {
      void handle(new URL(req.url ?? "/", `http://localhost:${port}`)).then(async (r) => {
        reply.writeHead(r.status, Object.fromEntries(r.headers));
        reply.end(await r.text());
      });
    });
    const up = await new Promise<boolean>((resolve) => {
      server.once("error", () => resolve(false));
      server.listen(port, host, () => resolve(true));
    });
    if (up) servers.push(server);
  }
  if (!servers.length) {
    stop(port, entry);
    console.warn(`sign-in: port ${port} is taken here; the address has to be pasted`);
  } else console.log(`sign-in: waiting for the browser on localhost:${port}`);
}

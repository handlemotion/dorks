// Link cards (packages/shared/src/cards.ts `LinkCard`): what a link a dork shared with `link_share` shows in the chat, read from the
// page's Open Graph and Twitter meta tags. The bridge's `share_link` op (a box dork's link_share), the brain's link_share (brainTools.ts)
// and members' GET /v1/orgs/:orgId/api/links?url= (the web's LinkCard) all read through `linkCard`, which keeps each card in D1
// (link_cards, per org) for a day, or an hour when the page could not be read.
//
// The Worker fetches a URL an agent or a member chose, so the fetch is guarded (`guardUrl`, `fetchPage`): http(s) on the default port
// only, no credentials in the URL, no IP literal or name that is private, loopback, link-local or otherwise not on the public internet,
// and every name resolved (DNS over HTTPS) to public addresses only; redirects are followed by hand, each hop checked the same way. One
// unfurl gets UNFURL_MS and reads at most MAX_PAGE_BYTES of the page, stopping at </head>. Only the card's text and an https image URL
// come back; the page's bytes never leave the Worker.
import { LINK_CARD, type LinkCard } from "@dorks/shared";
import type { RuntimeEnv } from "./env";

/** One unfurl's whole budget (DNS, redirects, reading the head). */
export const UNFURL_MS = 6_000;
/** How much of a page is read at most; the meta tags are in its head. */
export const MAX_PAGE_BYTES = 512 * 1024;
export const MAX_REDIRECTS = 4;
export const MAX_URL = 2000;
/** How long a card is kept: a read page for a day, one that could not be read for an hour (it may come up, or the guard may change). */
export const CARD_TTL_MS = 24 * 60 * 60 * 1000;
export const FAILED_TTL_MS = 60 * 60 * 1000;
/** Cards older than this are swept when a new one is written. */
const SWEEP_MS = 30 * 24 * 60 * 60 * 1000;
const USER_AGENT = "Mozilla/5.0 (compatible; DorksLinkPreview/1.0)";
const DOH = "https://cloudflare-dns.com/dns-query";

export { LINK_CARD };

/** A URL that cannot be a link card at all (not http(s), unparseable, too long): the caller's mistake, a 400. */
export class LinkError extends Error {
  readonly status = 400;
  readonly code = "invalid";
}

/** A URL the guard refuses or a page that cannot be read: the card is the fallback one, and `message` says why. */
class Unreadable extends Error {}

export type UnfurlDeps = {
  fetch: typeof fetch;
  /** A host name's addresses (A and AAAA); empty when it has none. Default: DNS over HTTPS through `fetch`. */
  resolve?: (host: string, signal: AbortSignal) => Promise<string[]>;
};

// ---------------------------------------------------------------- the guard

/** IPv4 ranges that are not the public internet (RFC 6890 and friends), as [network, prefix length]. */
const PRIVATE_V4: [string, number][] = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

function v4(ip: string): number | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some((p) => p > 255)) return null;
  return ((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0;
}

const PRIVATE_V4_NETS = PRIVATE_V4.map(([net, bits]) => ({ net: v4(net)!, mask: bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0 }));

/** An IPv6 address as its eight 16-bit groups, or null. Takes an IPv4 tail (`::ffff:1.2.3.4`) and a zone (dropped). */
function v6(ip: string): number[] | null {
  let s = ip
    .replace(/^\[|\]$/g, "")
    .replace(/%.*$/, "")
    .toLowerCase();
  if (!s.includes(":")) return null;
  const tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (tail) {
    const n = v4(tail[1]!);
    if (n === null) return null;
    s = s.slice(0, -tail[1]!.length) + ((n >>> 16).toString(16) + ":" + (n & 0xffff).toString(16));
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const group = (h: string) => (h ? h.split(":") : []);
  const head = group(halves[0]!);
  const rest = halves.length === 2 ? group(halves[1]!) : [];
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return null;
  const all = [...head, ...Array<string>(fill).fill("0"), ...rest];
  if (all.length !== 8 || all.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return all.map((g) => parseInt(g, 16));
}

/**
 * Whether an IP address is anything but a public one: private, loopback, link-local, CGNAT, multicast, documentation, reserved. For
 * IPv6 only global unicast (2000::/3) passes, less documentation, 6to4 and the IETF block (Teredo among it); an IPv4-mapped address is
 * judged as its IPv4. Anything that does not parse as an address counts as private.
 */
export function isPrivateIp(ip: string): boolean {
  const four = v4(ip);
  if (four !== null) return PRIVATE_V4_NETS.some(({ net, mask }) => (four & mask) >>> 0 === net);
  const six = v6(ip);
  if (!six) return true;
  // ::ffff:a.b.c.d, the IPv4-mapped form.
  if (six.slice(0, 5).every((g) => g === 0) && six[5] === 0xffff) return isPrivateIp(`${six[6]! >>> 8}.${six[6]! & 0xff}.${six[7]! >>> 8}.${six[7]! & 0xff}`);
  const first = six[0]!;
  if (first < 0x2000 || first > 0x3fff) return true;
  if (first === 0x2001 && (six[1]! === 0x0db8 || six[1]! < 0x0200)) return true;
  return first === 0x2002;
}

/** Names that never point at the public internet. */
const PRIVATE_NAMES = /(^|\.)(localhost|local|localdomain|internal|intranet|lan|home|corp|home\.arpa|onion|test|invalid)$/;

/**
 * Parses a link's URL and checks what can be checked without the network: http(s), the default port, no user or password, a public
 * name or address. Throws LinkError for what is not a web link at all and Unreadable for one the guard refuses.
 */
export function guardUrl(raw: string): URL {
  if (typeof raw !== "string" || !raw.trim()) throw new LinkError("url is required");
  if (raw.length > MAX_URL) throw new LinkError(`url is longer than ${MAX_URL} characters`);
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new LinkError("url is not a URL");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new LinkError("url must be http or https");
  if (!url.hostname) throw new LinkError("url has no host");
  const why = privateHost(url.hostname);
  if (why) throw new Unreadable(why);
  if (url.username || url.password) throw new Unreadable("a URL with a user name or password is not read");
  if (url.port) throw new Unreadable("only the default port (80 or 443) is read");
  return url;
}

/** Why a host (as `URL.hostname` writes it) is not on the public internet, or null when nothing short of DNS says it is not. */
function privateHost(hostname: string): string | null {
  const host = hostname.replace(/\.$/, "");
  if (host.startsWith("[") || v4(host) !== null) return isPrivateIp(host) ? "the address is private, loopback or link-local" : null;
  return !host.includes(".") || PRIVATE_NAMES.test(host) ? "the host is not on the public internet" : null;
}

/** A host's A and AAAA records over DNS over HTTPS (Cloudflare's resolver). */
async function dohResolve(f: typeof fetch, host: string, signal: AbortSignal): Promise<string[]> {
  const ask = async (type: "A" | "AAAA") => {
    const res = await f(`${DOH}?name=${encodeURIComponent(host)}&type=${type}`, { headers: { accept: "application/dns-json" }, signal });
    if (!res.ok) throw new Unreadable("the host's name could not be looked up");
    const body = (await res.json()) as { Status?: number; Answer?: { type: number; data: string }[] };
    return (body.Answer ?? []).filter((a) => a.type === (type === "A" ? 1 : 28)).map((a) => a.data);
  };
  const [a, aaaa] = await Promise.all([ask("A"), ask("AAAA")]);
  return [...a, ...aaaa];
}

/** The guard's network half: a name must resolve, and only to public addresses (a name for 127.0.0.1 is as private as the address). */
async function guardHost(url: URL, deps: UnfurlDeps, signal: AbortSignal) {
  const host = url.hostname.replace(/\.$/, "");
  if (host.startsWith("[") || v4(host) !== null) return; // an address, judged by guardUrl
  const addresses = await (deps.resolve ?? ((h, s) => dohResolve(deps.fetch, h, s)))(host, signal);
  if (!addresses.length) throw new Unreadable("the host's name does not resolve");
  if (addresses.some(isPrivateIp)) throw new Unreadable("the host's name points at a private address");
}

// ---------------------------------------------------------------- reading the page

/** A sign-in page a link redirected to: its meta tags would describe the sign-in, not the link. */
const SIGN_IN = /(^|\/)(login|log-in|signin|sign-in|sso|oauth|authorize|auth)(\/|$)/i;

/** Reads the page's head, following redirects by hand so each hop is guarded. Resolves with its final URL and the HTML read. */
export async function fetchPage(start: URL, deps: UnfurlDeps, signal: AbortSignal): Promise<{ url: URL; html: string }> {
  let url = start;
  for (let hop = 0; ; hop++) {
    await guardHost(url, deps, signal);
    const res = await deps.fetch(url.href, {
      redirect: "manual",
      signal,
      headers: { "user-agent": USER_AGENT, accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1", "accept-language": "en" },
    });
    if (res.status >= 300 && res.status < 400) {
      void res.body?.cancel().catch(() => {}); // never waited on: a slow server must not hold the unfurl
      const location = res.headers.get("location");
      if (!location) throw new Unreadable(`the page answered ${res.status} with nowhere to go`);
      if (hop >= MAX_REDIRECTS) throw new Unreadable("the link redirects too many times");
      const next = guardUrl(new URL(location, url).href);
      if (SIGN_IN.test(next.pathname)) throw new Unreadable("the page needs a sign-in");
      url = next;
      continue;
    }
    if (!res.ok) {
      void res.body?.cancel().catch(() => {}); // never waited on: a slow server must not hold the unfurl
      throw new Unreadable(`the page answered ${res.status}`);
    }
    const type = (res.headers.get("content-type") ?? "").toLowerCase();
    if (!/text\/html|application\/xhtml\+xml/.test(type)) {
      void res.body?.cancel().catch(() => {}); // never waited on: a slow server must not hold the unfurl
      throw new Unreadable(`it is not a web page (${type.split(";")[0] || "no content type"})`);
    }
    return { url, html: await readHead(res) };
  }
}

/** The response's text up to MAX_PAGE_BYTES or the end of its head, whichever comes first. */
async function readHead(res: Response): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let html = "";
  let bytes = 0;
  try {
    while (bytes < MAX_PAGE_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value.subarray(0, MAX_PAGE_BYTES - bytes);
      bytes += chunk.length;
      html += decoder.decode(chunk, { stream: true });
      if (/<\/head\s*>/i.test(html.slice(-chunk.length - 16))) break;
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
  return html;
}

// ---------------------------------------------------------------- the meta tags

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…", middot: "·", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“" };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED[e.toLowerCase()] ?? whole;
  });
}

const clean = (s: string | undefined, max: number) => {
  // Twice: some sites (GitHub's PR descriptions) encode their text's entities again. The card is text, never HTML, either way.
  const t = s ? decodeEntities(decodeEntities(s)).replace(/\s+/g, " ").trim() : "";
  if (!t) return undefined;
  return t.length > max ? t.slice(0, max - 1).trimEnd() + "…" : t;
};

function attributes(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([a-zA-Z_:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) out[m[1]!.toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? "";
  return out;
}

/** An image URL the viewer's browser may load: https, no credentials, not a private host. */
function imageUrl(raw: string | undefined, base: URL): string | undefined {
  if (!raw) return undefined;
  try {
    const u = new URL(decodeEntities(raw.trim()), base);
    if (u.protocol !== "https:" || u.username || u.password || u.href.length > MAX_URL || privateHost(u.hostname)) return undefined;
    return u.href;
  } catch {
    return undefined;
  }
}

/** The card's text and image from a page's HTML: Open Graph first, then Twitter, then the plain title and description. */
export function parseMeta(html: string, base: URL): Pick<LinkCard, "title" | "description" | "image" | "siteName"> {
  const end = html.search(/<\/head\s*>/i);
  const head = end < 0 ? html : html.slice(0, end);
  const meta: Record<string, string> = {};
  for (const m of head.matchAll(/<meta\b[^>]*>/gi)) {
    const a = attributes(m[0]);
    const key = (a.property ?? a.name ?? a.itemprop ?? "").toLowerCase();
    if (key && a.content !== undefined && !(key in meta)) meta[key] = a.content;
  }
  const title = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(head)?.[1];
  const pick = (...keys: string[]) => keys.map((k) => meta[k]).find((v) => v && v.trim());
  return {
    title: clean(pick("og:title", "twitter:title") ?? title, 200),
    description: clean(pick("og:description", "twitter:description", "description"), 300),
    image: imageUrl(pick("og:image:secure_url", "og:image", "og:image:url", "twitter:image", "twitter:image:src", "image"), base),
    siteName: clean(pick("og:site_name", "application-name"), 100),
  };
}

// ---------------------------------------------------------------- the card

export const domainOf = (url: URL) => url.hostname.replace(/^www\./, "").replace(/\.$/, "");

const strip = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

/** Reads a link's card from the network, guarded. Never throws for a page that cannot be read: that is the fallback card and its `reason`. */
export async function unfurl(raw: string, deps: UnfurlDeps = { fetch: (...a) => fetch(...a) }): Promise<{ card: LinkCard; reason?: string }> {
  const url = guardUrlOrFallback(raw);
  if ("card" in url) return url;
  const signal = AbortSignal.timeout(UNFURL_MS);
  try {
    const page = await fetchPage(url, deps, signal);
    const meta = parseMeta(page.html, page.url);
    if (!meta.title && !meta.description) return { card: fallback(url), reason: "the page has no title or description" };
    return { card: strip({ url: url.href, domain: domainOf(url), ...meta, unfurled: true }) };
  } catch (e) {
    if (e instanceof LinkError) throw e;
    const reason = e instanceof Unreadable ? e.message : signal.aborted ? `the page took longer than ${UNFURL_MS / 1000} s` : "the page could not be reached";
    return { card: fallback(url), reason };
  }
}

/** The card of a page that could not be read: the link (never its user name or password) and its domain. */
function fallback(url: URL): LinkCard {
  const shown = new URL(url.href);
  shown.username = "";
  shown.password = "";
  return { url: shown.href, domain: domainOf(shown), unfurled: false };
}

function guardUrlOrFallback(raw: string): URL | { card: LinkCard; reason: string } {
  try {
    return guardUrl(raw);
  } catch (e) {
    if (e instanceof Unreadable) return { card: fallback(new URL(raw.trim())), reason: e.message };
    throw e;
  }
}

/**
 * A link's card for this org: from D1 when it was read lately, else unfurled and kept. `reason` says why a fallback card is one (for
 * the agent's tool result; the app does not show it). Throws LinkError for a URL that is not an http(s) link.
 */
export async function linkCard(env: Pick<RuntimeEnv, "DB">, orgId: string, raw: string, deps?: UnfurlDeps, now = Date.now()): Promise<{ card: LinkCard; reason?: string }> {
  const url = (() => {
    try {
      return new URL(String(raw ?? "").trim());
    } catch {
      throw new LinkError("url is not a URL");
    }
  })();
  // The page is the same whatever its fragment, so one card serves every #section of it; the card keeps the link as given.
  const page = new URL(url.href);
  page.hash = "";
  const target = page.href;
  // Never a user name or password in D1: the key is the link without them (such a link is refused, and its card has none either).
  page.username = "";
  page.password = "";
  const key = page.href;
  const row = await env.DB.prepare("select card, unfurled, fetched_at from link_cards where org_id = ? and url = ?").bind(orgId, key).first<{ card: string; unfurled: number; fetched_at: number }>();
  if (row && now - row.fetched_at < (row.unfurled ? CARD_TTL_MS : FAILED_TTL_MS)) {
    const kept = JSON.parse(row.card) as LinkCard & { reason?: string };
    const { reason, ...card } = kept;
    return { card: { ...card, url: card.url + url.hash }, ...(reason ? { reason } : {}) };
  }
  const read = await unfurl(target, deps);
  await env.DB.batch([
    env.DB.prepare("insert or replace into link_cards (org_id, url, card, unfurled, fetched_at) values (?, ?, ?, ?, ?)").bind(
      orgId,
      key,
      JSON.stringify({ ...read.card, ...(read.reason ? { reason: read.reason } : {}) }),
      read.card.unfurled ? 1 : 0,
      now,
    ),
    env.DB.prepare("delete from link_cards where org_id = ? and fetched_at < ?").bind(orgId, now - SWEEP_MS),
  ]);
  return { ...read, card: { ...read.card, url: read.card.url + url.hash } };
}

// Link cards (packages/shared/src/cards.ts `LinkCard`): what a link a dork shared with `link_share` shows in the chat, read from the
// page's Open Graph and Twitter meta tags. The bridge's `share_link` op (a box dork's link_share) and the brain's link_share
// (brainTools.ts) share a link: its card is read (or found fresh in D1, link_cards, per org: a day, an hour when the page could not be
// read) and its picture fetched and kept as one of the dork's chat images (`keep`: chatImages.ts keepImage), so viewers load it from Dorks
// (`imageId`, GET .../images/:id), never from the third-party host. Members' GET /v1/orgs/:orgId/api/links?url= (the web's LinkCard)
// only reads what was kept, whatever its age (a card shows the page as it was when shared); a link no one shared is read then, without
// its picture. A card also carries the site's icon (`iconId`): the page's declared icon, else /favicon.ico, fetched once per card and
// kept as an org image (`keepIcon`: chatImages.ts keepIcon), for viewers too, so an inline reference to the site (the web's Reference)
// shows it without the viewer asking the site.
//
// The Worker fetches URLs an agent or a member chose, so every fetch is guarded (`guardUrl`, `guardedFetch`): http(s) on the default
// port only (https only for a picture), no credentials in the URL, no IP literal or name that is private, loopback, link-local or
// otherwise not on the public internet, and every name resolved (DNS over HTTPS) to public addresses only. Redirects are followed by
// hand and every hop is checked again before it is fetched. The check and the fetch resolve the name separately, so a name that
// changes its answer in between (DNS rebinding) is not caught here; that is accepted because a deployed Worker's fetch leaves from
// Cloudflare's network and cannot reach private ranges at all, so the guard is defense in depth (and what holds under `wrangler dev`).
// A page gets UNFURL_MS and at most MAX_PAGE_BYTES, read up to </head>; a picture IMAGE_MS and at most MAX_IMAGE_BYTES of PNG, JPEG,
// WebP or GIF (never SVG), checked by its bytes. Only the card's text and the stored picture come back.
import { LINK_CARD, type LinkCard } from "@dorks/shared";
import type { RuntimeEnv } from "./env";

/** One unfurl's whole budget (DNS, redirects, reading the head). */
export const UNFURL_MS = 6_000;
/** How much of a page is read at most; the meta tags are in its head. */
export const MAX_PAGE_BYTES = 512 * 1024;
export const MAX_REDIRECTS = 4;
/** A card's picture: its own budget, and at most this many bytes (chatImages.ts re-encodes a large one to fit a D1 row). */
export const IMAGE_MS = 5_000;
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const IMAGE_TYPES = /^image\/(png|jpeg|webp|gif)\b/;
/** A site's icon: small, and often an ICO file (only a PNG inside one is kept: `pngFromIco`). Never SVG. */
export const MAX_ICON_BYTES = 256 * 1024;
const ICON_TYPES = /^image\/(png|jpeg|webp|gif|x-icon|vnd\.microsoft\.icon)\b/;
type Fetched = { types: RegExp; max: number; accept: string; what: string };
const PICTURE: Fetched = { types: IMAGE_TYPES, max: MAX_IMAGE_BYTES, accept: "image/png,image/jpeg,image/webp,image/gif;q=0.9", what: "picture" };
const ICON: Fetched = { types: ICON_TYPES, max: MAX_ICON_BYTES, accept: "image/png,image/x-icon,image/vnd.microsoft.icon,image/webp,image/jpeg,image/gif;q=0.9", what: "icon" };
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

/**
 * The guard's network half: a name must resolve, and only to public addresses (a name for 127.0.0.1 is as private as the address).
 * Checked before each fetch and each redirect hop; the fetch resolves the name again (see the header on why that gap is accepted).
 */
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

/**
 * Fetches a URL the guard allows, following redirects by hand so each hop is guarded before it is fetched (at most MAX_REDIRECTS; a
 * redirect to a sign-in page is refused). Resolves with the final URL and its 2xx response; anything else is Unreadable.
 */
async function guardedFetch(start: URL, deps: UnfurlDeps, signal: AbortSignal, accept: string): Promise<{ url: URL; res: Response }> {
  let url = start;
  for (let hop = 0; ; hop++) {
    await guardHost(url, deps, signal);
    const res = await deps.fetch(url.href, { redirect: "manual", signal, headers: { "user-agent": USER_AGENT, accept, "accept-language": "en" } });
    if (res.status >= 300 && res.status < 400) {
      drop(res);
      const location = res.headers.get("location");
      if (!location) throw new Unreadable(`it answered ${res.status} with nowhere to go`);
      if (hop >= MAX_REDIRECTS) throw new Unreadable("the link redirects too many times");
      const next = guardUrl(new URL(location, url).href);
      if (SIGN_IN.test(next.pathname)) throw new Unreadable("the page needs a sign-in");
      url = next;
      continue;
    }
    if (!res.ok) {
      drop(res);
      throw new Unreadable(`the page answered ${res.status}`);
    }
    return { url, res };
  }
}

/** Never waited on: a slow server must not hold the unfurl. */
const drop = (res: Response) => void res.body?.cancel().catch(() => {});
const typeOf = (res: Response) => (res.headers.get("content-type") ?? "").toLowerCase();

/** Reads the page's head (guardedFetch). Resolves with its final URL and the HTML read. */
export async function fetchPage(start: URL, deps: UnfurlDeps, signal: AbortSignal): Promise<{ url: URL; html: string }> {
  const { url, res } = await guardedFetch(start, deps, signal, "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1");
  if (!/text\/html|application\/xhtml\+xml/.test(typeOf(res))) {
    drop(res);
    throw new Unreadable(`it is not a web page (${typeOf(res).split(";")[0] || "no content type"})`);
  }
  return { url, html: await readHead(res) };
}

/** A card's picture (guardedFetch, https only): its bytes, at most MAX_IMAGE_BYTES of an image type chatImages.ts keeps. */
export async function fetchImage(src: string, deps: UnfurlDeps, signal: AbortSignal, kind: Fetched = PICTURE): Promise<Uint8Array> {
  const start = guardUrl(src);
  if (start.protocol !== "https:") throw new Unreadable(`a ${kind.what} is read over https only`);
  const { res } = await guardedFetch(start, deps, signal, kind.accept);
  if (!kind.types.test(typeOf(res))) {
    drop(res);
    throw new Unreadable(`the ${kind.what} is not a PNG, JPEG, WebP or GIF (${typeOf(res).split(";")[0] || "no content type"})`);
  }
  if (Number(res.headers.get("content-length") ?? 0) > kind.max) {
    drop(res);
    throw new Unreadable(`the ${kind.what} is too large`);
  }
  const reader = res.body!.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > kind.max) {
      void reader.cancel().catch(() => {});
      throw new Unreadable(`the ${kind.what} is too large`);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) (bytes.set(c, at), (at += c.length));
  return bytes;
}

/**
 * The largest PNG inside an ICO file (favicon.ico), or undefined when it holds only bitmaps: an ICO is a directory of images, each a
 * PNG or a BMP without its file header, and only the first kind is an image chatImages.ts keeps.
 */
export function pngFromIco(b: Uint8Array): Uint8Array | undefined {
  if (b.length < 6) return undefined;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (v.getUint16(0, true) !== 0 || v.getUint16(2, true) !== 1) return undefined;
  const count = Math.min(v.getUint16(4, true), 64);
  let best: { width: number; bytes: Uint8Array } | undefined;
  for (let i = 0; i < count; i++) {
    const at = 6 + i * 16;
    if (at + 16 > b.length) break;
    const width = b[at] || 256;
    const size = v.getUint32(at + 8, true);
    const offset = v.getUint32(at + 12, true);
    if (size < 8 || offset + size > b.length) continue;
    const bytes = b.subarray(offset, offset + size);
    if (!PNG_MAGIC.every((x, k) => bytes[k] === x)) continue;
    if (!best || width > best.width) best = { width, bytes };
  }
  return best?.bytes;
}
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** A site's icon (guardedFetch, https only), as an image chatImages.ts keeps: the file itself, or the PNG inside an ICO. */
export async function fetchIcon(src: string, deps: UnfurlDeps, signal: AbortSignal): Promise<Uint8Array> {
  const bytes = await fetchImage(src, deps, signal, ICON);
  if (bytes.length >= 4 && bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 1 && bytes[3] === 0) {
    const png = pngFromIco(bytes);
    if (!png) throw new Unreadable("the icon is an ICO file with no PNG in it");
    return png;
  }
  return bytes;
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

/** A picture's URL worth fetching: https, no credentials, not a private host (guardedFetch checks it again). */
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

/**
 * The icon a page declares (`<link rel="icon">`, `apple-touch-icon`): a PNG icon first, then the touch icon (a PNG too), then any
 * other that is not SVG. Undefined when it declares none worth fetching; the site's /favicon.ico is tried then (`defaultIcon`).
 */
function iconUrl(head: string, base: URL): string | undefined {
  let best: { src: string; score: number } | undefined;
  for (const m of head.matchAll(/<link\b[^>]*>/gi)) {
    const a = attributes(m[0]);
    const rel = (a.rel ?? "").toLowerCase().split(/\s+/);
    const touch = rel.includes("apple-touch-icon") || rel.includes("apple-touch-icon-precomposed");
    if (!a.href || (!rel.includes("icon") && !touch)) continue;
    const type = (a.type ?? "").toLowerCase();
    const path = a.href.split(/[?#]/)[0]!.toLowerCase();
    if (type.includes("svg") || path.endsWith(".svg")) continue;
    const src = imageUrl(a.href, base);
    if (!src) continue;
    const score = touch ? 2 : type.includes("png") || path.endsWith(".png") ? 3 : 1;
    if (!best || score > best.score) best = { src, score };
  }
  return best?.src;
}

/** Where a site's icon is when its page names none (or could not be read): /favicon.ico, over https on the default port. */
function defaultIcon(page: string): string | undefined {
  try {
    const u = new URL(page);
    return u.protocol === "https:" && !u.port && !u.username && !u.password ? `${u.origin}/favicon.ico` : undefined;
  } catch {
    return undefined;
  }
}

/** The card's text and image from a page's HTML: Open Graph first, then Twitter, then the plain title and description. */
export function parseMeta(html: string, base: URL): Pick<Kept, "title" | "description" | "imageSrc" | "siteName" | "iconSrc"> {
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
    imageSrc: imageUrl(pick("og:image:secure_url", "og:image", "og:image:url", "twitter:image", "twitter:image:src", "image"), base),
    siteName: clean(pick("og:site_name", "application-name"), 100),
    iconSrc: iconUrl(head, base),
  };
}

// ---------------------------------------------------------------- the card

export const domainOf = (url: URL) => url.hostname.replace(/^www\./, "").replace(/\.$/, "");

/**
 * A card as D1 keeps it: the picture's and the icon's source URLs beside their stored copies, whether the icon was asked for (once per
 * read of the page: a site without one is not asked on every view), and why a fallback card is one. Only `LinkCard` leaves.
 */
export type Kept = LinkCard & { imageSrc?: string; iconSrc?: string; iconTried?: true; reason?: string };

const strip = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

/** Reads a link's card from the network, guarded. Never throws for a page that cannot be read: that is the fallback card and its `reason`. */
export async function unfurl(raw: string, deps: UnfurlDeps = { fetch: (...a) => fetch(...a) }): Promise<{ card: Kept; reason?: string }> {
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

export type CardOptions = {
  /**
   * A dork shares the link: its card is read again when stale, and its picture is fetched and handed to `keep`, which stores it
   * (chatImages.ts keepImage, as the dork's image) and resolves with its id. Absent: a viewer, who only reads.
   */
  keep?: (bytes: Uint8Array) => Promise<string>;
  /**
   * Stores the site's icon (chatImages.ts keepIcon, as the org's: one per icon URL) and resolves with its id. Viewers pass it too: an
   * icon is fetched once per card, whoever reads it first. Absent: the card has no icon.
   */
  keepIcon?: (src: string, bytes: Uint8Array) => Promise<string>;
  deps?: UnfurlDeps;
  now?: number;
};

const shown = ({ reason: _reason, imageSrc: _src, iconSrc: _icon, iconTried: _tried, ...card }: Kept, hash: string): LinkCard => ({ ...card, url: card.url + hash });

/**
 * A link's card for this org, and why a fallback card is one (`reason`, for the agent's tool result; the app does not show it). A share
 * (`keep`) reads the page again when its card is stale and keeps its picture; a viewer reads what was kept, whatever its age, and the
 * page (without its picture) only when nothing was. Either fetches the site's icon when the card has none and it was not asked for yet
 * (`keepIcon`). Throws LinkError for a URL that is not an http(s) link.
 */
export async function linkCard(env: RuntimeEnv, orgId: string, raw: string, opts: CardOptions = {}): Promise<{ card: LinkCard; reason?: string }> {
  const now = opts.now ?? Date.now();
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
  let kept = row ? (JSON.parse(row.card) as Kept) : undefined;
  const fresh = row && now - row.fetched_at < (row.unfurled ? CARD_TTL_MS : FAILED_TTL_MS);
  const { keep, keepIcon } = opts;
  const deps = opts.deps ?? { fetch: (...a) => fetch(...a) };
  const wantsPicture = (k: Kept) => !!keep && k.unfurled && !!k.imageSrc && !k.imageId;
  const wantsIcon = (k: Kept) => !!keepIcon && !k.iconId && !k.iconTried;
  if (kept && !wantsIcon(kept) && (!keep || (fresh && !wantsPicture(kept)))) return { card: shown(kept, url.hash), ...(kept.reason ? { reason: kept.reason } : {}) };
  // When the page was read: a card that only gains its icon keeps its age.
  let readAt = row?.fetched_at ?? now;
  if (!kept || (keep && !fresh)) {
    const before = kept;
    kept = (({ card, reason }) => ({ ...card, ...(reason ? { reason } : {}) }))(await unfurl(target, opts.deps));
    // The icon it already has stands while the page names the same one.
    if (before?.iconId && before.iconSrc === kept.iconSrc) kept = { ...kept, iconId: before.iconId, iconTried: true };
    readAt = now;
  }
  if (keep && wantsPicture(kept)) {
    // A picture that cannot be read or kept leaves the card without one; the card itself still stands.
    const id = await fetchImage(kept.imageSrc!, deps, AbortSignal.timeout(IMAGE_MS))
      .then(keep)
      .catch((e: unknown) => (console.warn("link cards: no picture", e instanceof Error ? e.message : e), undefined));
    if (id) kept = { ...kept, imageId: id };
    readAt = now;
  }
  if (keepIcon && wantsIcon(kept)) {
    // Asked for once: a site with no icon (or one that cannot be kept) is not asked again until its page is read again.
    const src = kept.iconSrc ?? defaultIcon(kept.url);
    const id = src
      ? await fetchIcon(src, deps, AbortSignal.timeout(IMAGE_MS))
          .then((bytes) => keepIcon(src, bytes))
          .catch(() => undefined)
      : undefined;
    kept = { ...kept, ...(id ? { iconId: id } : {}), iconTried: true };
  }
  await env.DB.batch([
    env.DB.prepare("insert or replace into link_cards (org_id, url, card, unfurled, fetched_at) values (?, ?, ?, ?, ?)").bind(orgId, key, JSON.stringify(kept), kept.unfurled ? 1 : 0, readAt),
    env.DB.prepare("delete from link_cards where org_id = ? and fetched_at < ?").bind(orgId, now - SWEEP_MS),
  ]);
  return { card: shown(kept, url.hash), ...(kept.reason ? { reason: kept.reason } : {}) };
}

import { WORKER_ATTACHMENT } from "./cards.ts";

/**
 * An inline reference: what a link in a message points at, which decides how the thread draws it (apps/web Reference.tsx). One quiet
 * chip for all three: a small icon, then the words, inline in the sentence.
 * - a worker (`[Fix login](dorks-worker:<id>)`, what `worker_share` returns): its face and title, opening its chat;
 * - a GitHub pull request or issue: the GitHub mark and `#981` (`owner/repo#981` in another repository);
 * - any other web link: the site's icon and the link's words.
 */
export type Reference =
  | { kind: "worker"; id: string }
  | { kind: "github"; type: "pull" | "issue"; owner: string; repo: string; number: number; url: string }
  | { kind: "link"; url: string; domain: string; origin: string };

const WORKER_ID = /^[A-Za-z0-9_-]{1,64}$/;
const GITHUB = /^\/([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)\/([A-Za-z0-9._-]+)\/(pull|issues)\/(\d{1,9})(?:[/?#]|$)/;

/** What a link's target refers to; undefined for anything that is not a worker or a web link (an anchor, mailto:, a file path). */
export function parseReference(href: string): Reference | undefined {
  const target = href.trim();
  if (target.startsWith(WORKER_ATTACHMENT)) {
    const id = target.slice(WORKER_ATTACHMENT.length);
    return WORKER_ID.test(id) ? { kind: "worker", id } : undefined;
  }
  if (!/^https?:\/\//i.test(target)) return undefined;
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    return undefined;
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  if (!host) return undefined;
  const gh = host === "github.com" ? GITHUB.exec(url.pathname + url.search + url.hash) : null;
  if (gh) return { kind: "github", type: gh[3] === "pull" ? "pull" : "issue", owner: gh[1]!, repo: gh[2]!, number: Number(gh[4]), url: url.href };
  return { kind: "link", url: url.href, domain: host, origin: url.origin };
}

/** A GitHub reference's words: `#981` in one of the thread's own repositories (`home`, or when none is known), else `owner/repo#981`. */
export function githubReferenceLabel(ref: Extract<Reference, { kind: "github" }>, home: readonly string[] = []): string {
  const full = `${ref.owner}/${ref.repo}`.toLowerCase();
  const here = !home.length || home.some((r) => r.toLowerCase() === full);
  return here ? `#${ref.number}` : `${ref.owner}/${ref.repo}#${ref.number}`;
}

/** A plain link's words: the link's own text, or for a bare URL (its text is the URL) the address without its scheme, `www.` and last slash. */
export function linkReferenceLabel(text: string, url: string): string {
  const words = text.trim();
  const bare = (s: string) =>
    s
      .replace(/^https?:\/\//i, "")
      .replace(/^www\./i, "")
      .replace(/\/$/, "");
  if (!words) return bare(url);
  return /^https?:\/\//i.test(words) && bare(words) === bare(url) ? bare(url) : words;
}

const BARE_URL = /https?:\/\/[^\s<>"'`]+/gi;

/** A URL as written in a sentence, without the punctuation that ends the sentence or closes a bracket around it. */
function trimUrl(raw: string): string {
  let url = raw;
  for (;;) {
    const last = url.at(-1)!;
    if (/[.,;:!?'"*_~]/.test(last)) url = url.slice(0, -1);
    else if (last === ")" && url.split("(").length <= url.split(")").length - 1) url = url.slice(0, -1);
    else if (last === "]" && url.split("[").length <= url.split("]").length - 1) url = url.slice(0, -1);
    else return url;
  }
}

/** Plain text (a message the user typed) cut at the web addresses in it, in order: each is a reference, the rest text. */
export function splitReferences(text: string): ({ text: string } | { url: string })[] {
  const out: ({ text: string } | { url: string })[] = [];
  let at = 0;
  for (const m of text.matchAll(BARE_URL)) {
    const url = trimUrl(m[0]);
    if (!parseReference(url)) continue;
    if (m.index > at) out.push({ text: text.slice(at, m.index) });
    out.push({ url });
    at = m.index + url.length;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}

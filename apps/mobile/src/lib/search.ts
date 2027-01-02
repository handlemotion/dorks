import type { Dork, MessageHit } from "@dorks/client";
import type { SessionPr } from "@dorks/shared";
import { isDork } from "@/lib/screenKind";

/**
 * Search on the phone (SearchOverlay): dorks, workers and pull requests are matched here, from the list the app already holds, so they
 * show on every keystroke; messages come from the workspace's search (GET /api/search) a moment later. A query is its words, each the
 * start of a word in what it searches (case and accents ignored), all required.
 */
export type Span = [number, number];
type PrRef = Pick<SessionPr, "number" | "url" | "state" | "repo" | "title">;
export type Hit =
  | { kind: "dork"; key: string; dork: Dork; title: string; spans: Span[] }
  | { kind: "worker"; key: string; dork: Dork; title: string; spans: Span[]; detail?: string }
  | { kind: "pr"; key: string; dork: Dork; pr: PrRef; title: string; spans: Span[] }
  | { kind: "message"; key: string; dork: Dork | undefined; message: MessageHit; title: string; spans: Span[] }
  | { kind: "page"; key: string; dork?: undefined; page: AppPage; title: string; spans: Span[] };

/** The app's own pages, so search doubles as the way around the app: each opens directly. `words` are what else people call it. */
export type AppPageId = "account" | "settings" | "builds" | "customize" | "automations" | "usage" | "github" | "vault" | "plan" | "invite" | "notifications";
export type AppPage = { id: AppPageId; title: string; detail: string; words: string };
export const APP_PAGES: readonly AppPage[] = [
  { id: "builds", title: "Builds", detail: "Sandbox images, repositories and machine sizes", words: "build builds image sandbox environment docker machine setup" },
  { id: "customize", title: "Plugins", detail: "Skills, MCP servers and connected apps", words: "customize skills mcp servers connections connected apps integrations tools" },
  { id: "automations", title: "Automations", detail: "Routines that run on a schedule", words: "routines schedule scheduled cron jobs recurring" },
  { id: "usage", title: "Usage", detail: "Claude, Antigravity and compute limits", words: "usage quota limits claude antigravity gemini boat rate pace" },
  { id: "account", title: "Account", detail: "You, your workspaces and Sign out", words: "profile me workspace workspaces switch organization org team sign out log out" },
  { id: "github", title: "GitHub", detail: "The Dorks Agents app and your GitHub account", words: "git repos repositories install app connection connections integrations pull requests commits" },
  { id: "vault", title: "Vault", detail: "Logins, keys, cards and notes agents may use", words: "secrets passwords keys api tokens credentials logins cards notes" },
  { id: "plan", title: "Plan", detail: "Your workspace's plan, trial and members", words: "billing subscription teams free trial members seats invoices payment upgrade" },
  { id: "invite", title: "Invitations", detail: "Join a workspace you were invited to", words: "invite invites join members team" },
  { id: "notifications", title: "Notifications", detail: "Your dorks' messages on this phone, and muted dorks", words: "push alerts notify mute muted sounds badges banners" },
  { id: "settings", title: "Settings", detail: "Invitations, the app’s version and Sign out", words: "preferences options version about" },
];

/** Lower case with accents removed, one code unit per input code unit where it can be, so offsets into it are offsets into the text. */
const fold = (s: string) =>
  Array.from(s, (ch) => {
    const base = ch
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();
    return base.length === ch.length ? base : ch.toLowerCase().length === ch.length ? ch.toLowerCase() : ch;
  }).join("");

export const termsOf = (q: string) => fold(q).match(/[\p{L}\p{N}]+/gu) ?? [];

/** Where each term starts a word of `text` (its first such place), or null when one does not. */
export function matchSpans(text: string, terms: string[]): Span[] | null {
  if (!terms.length) return null;
  const folded = fold(text);
  const spans: Span[] = [];
  for (const t of terms) {
    let at = -1;
    for (let i = folded.indexOf(t); i >= 0; i = folded.indexOf(t, i + 1))
      if (i === 0 || !/[\p{L}\p{N}]/u.test(folded[i - 1]!)) {
        at = i;
        break;
      }
    if (at < 0) return null;
    spans.push([at, at + t.length]);
  }
  return spans.sort((a, b) => a[0] - b[0]);
}

/** A match over several fields: spans in the first (the title) when the title alone matches, else every term somewhere. */
function matchFields(terms: string[], title: string, ...more: (string | undefined)[]): Span[] | null {
  const own = matchSpans(title, terms);
  if (own) return own;
  const all = [title, ...more.filter(Boolean)].join("\n");
  return matchSpans(all, terms) ? [] : null;
}

/** How good a hit is: the title starting with the query first, then a match in the title, then anywhere; ties go to the most recent. */
export const rank = (spans: Span[]) => (spans.length && spans[0]![0] === 0 ? 0 : spans.length ? 1 : 2);

const dorkName = (d: Dork) => d.title || (isDork(d) ? "New dork" : "New worker");
const prsOf = (d: Dork): PrRef[] =>
  d.prs?.length
    ? d.prs
    : d.prUrl
      ? [{ url: d.prUrl, number: Number(/\/pull\/(\d+)/.exec(d.prUrl)?.[1]) || 0, state: d.prState ?? "open", repo: /github\.com\/([^/]+\/[^/]+)/.exec(d.prUrl)?.[1] ?? d.repo }]
      : [];

/** Dorks, workers and pull requests that match `q`, best first in each group, at most `max` of each. */
export function searchLocal(dorks: readonly Dork[] | undefined, q: string, max = 6) {
  const terms = termsOf(q);
  const out = { dorks: [] as Hit[], workers: [] as Hit[], prs: [] as Hit[] };
  if (!terms.length || !dorks) return out;
  const scored: { hit: Hit; score: number; at: number }[] = [];
  for (const d of dorks) {
    if (d.archived) continue;
    const title = dorkName(d);
    if (isDork(d)) {
      const spans = matchFields(terms, title);
      if (spans) scored.push({ hit: { kind: "dork", key: `d:${d.id}`, dork: d, title, spans }, score: rank(spans), at: d.lastActivityAt });
    } else {
      const spans = matchFields(terms, title, d.repo, d.branch, d.statusNote);
      const detail = d.statusNote || d.repo || undefined;
      if (spans) scored.push({ hit: { kind: "worker", key: `w:${d.id}`, dork: d, title, spans, detail }, score: rank(spans), at: d.lastActivityAt });
    }
    for (const pr of prsOf(d)) {
      const prTitle = pr.title || `Pull request #${pr.number}`;
      // "#12" and "12" find pull request 12; a number matches the start of its digits.
      const spans = matchFields(terms, prTitle, `#${pr.number}`, pr.repo, title);
      if (spans) scored.push({ hit: { kind: "pr", key: `p:${pr.url}`, dork: d, pr, title: prTitle, spans }, score: rank(spans), at: d.lastActivityAt });
    }
  }
  scored.sort((a, b) => a.score - b.score || b.at - a.at);
  for (const { hit } of scored) {
    const group = hit.kind === "dork" ? out.dorks : hit.kind === "worker" ? out.workers : out.prs;
    if (group.length < max) group.push(hit);
  }
  return out;
}

/** The app's pages that match `q` (every one when it is empty), best first. */
export function searchPages(pages: readonly AppPage[], q: string): Hit[] {
  const terms = termsOf(q);
  const hit = (page: AppPage, spans: Span[]): Hit => ({ kind: "page", key: `page:${page.id}`, page, title: page.title, spans });
  if (!terms.length) return pages.map((p) => hit(p, []));
  return pages
    .flatMap((p) => {
      const spans = matchFields(terms, p.title, p.detail, p.words);
      return spans ? [{ h: hit(p, spans), score: rank(spans) }] : [];
    })
    .sort((a, b) => a.score - b.score)
    .map(({ h }) => h);
}

/** The best of a group's hits (its order among the groups): a title starting with the query, then a title match, then anywhere. */
export const bestOf = (hits: Hit[]) => Math.min(3, ...hits.map((h) => (h.kind === "message" ? 2 : rank(h.spans))));

/** The workspace search's messages as hits, each with the chat it is in (a chat the list does not hold is still shown, unnamed). */
export function messageHits(messages: MessageHit[], dorks: readonly Dork[] | undefined): Hit[] {
  const byId = new Map((dorks ?? []).map((d) => [d.id, d]));
  return messages.map((m, i) => ({ kind: "message", key: `m:${m.dorkId}:${m.at}:${i}`, dork: byId.get(m.dorkId), message: m, title: m.text, spans: m.highlights }));
}

/** Recent searches: the newest first, each once (case aside), at most `max`. */
export function remember(recent: string[], q: string, max = 8) {
  const query = q.trim().replace(/\s+/g, " ");
  if (!query) return recent;
  return [query, ...recent.filter((r) => r.toLowerCase() !== query.toLowerCase())].slice(0, max);
}

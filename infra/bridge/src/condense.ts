// Yapgate: when a turn ends, the user reads only its final answer (the work before it folds away), so a long one is condensed by the
// harness's separate model session (`oneShot`). The transcript keeps the
// agent's own text; the condensed one rides next to it (`answer_condensed`) and the app shows it first, the full answer a click away.
// A rewrite that drops something the user needs (an image, a PR link, a code block) or is not much shorter is thrown away.

/** Final answers with more words than this (outside code blocks) are condensed; the rewrite must come back at most `keep` as long. */
export const YAPGATE = { words: 150, keep: 0.75, maxChars: 4000 } as const;

const FENCE = /```[\s\S]*?(?:```|$)/g;
const IMAGE = /!\[[^\]]*\]\(\s*([^)\s]+)[^)]*\)/g;
/** A shared file's target (`file_share`): its download is only in the message. */
const SHARED_FILE = /dorks-file:[^)\s]+/g;
/** Pull request, issue and commit links: what the user acts on. */
const GITHUB_REF = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:pull|issues|commit)\/[\w]+/g;

/** Words a reader reads: outside code blocks, a link's or image's URL not counted. */
export function readWords(text: string): number {
  return text
    .replace(FENCE, " ")
    .replace(/\]\([^)]*\)/g, "] ")
    .split(/\s+/)
    .filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

export const needsCondensing = (text: string): boolean => readWords(text) > YAPGATE.words;

/** What a condensed answer must carry over unchanged: every image, code block and GitHub PR, issue or commit link. */
function kept(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(IMAGE)) out.add(m[1]!);
  for (const m of text.matchAll(SHARED_FILE)) out.add(m[0]);
  for (const m of text.matchAll(GITHUB_REF)) out.add(m[0]);
  for (const m of text.matchAll(FENCE)) out.add(m[0].trim());
  return [...out];
}

export function condensePrompt(text: string): string {
  return [
    "Rewrite this message from a coding agent to its user so it is quick to read. The user sees only this message, none of the work before it.",
    "",
    "- Open with the outcome in one plain sentence.",
    "- Then at most 4 short bullets, one line each: what changed, how it was checked, and what needs the user (a decision, a review, a merge).",
    "- Keep every question the message asks the user, word for word.",
    "- Keep every image line (![...](...)), every file line ([...](dorks-file:...)), every GitHub link and every fenced code block exactly as written, on lines of their own. Keep other links that matter.",
    "- Keep facts exact: numbers, names, file paths, commands, URLs. Add nothing that is not in the message.",
    "- Drop recaps of the steps taken, background, restated requests, hedging and closing offers.",
    "- Same language and voice as the message (first person if it uses it). Markdown, no headings, no bold labels.",
    "",
    "Reply with the rewritten message only.",
    "",
    "<message>",
    text,
    "</message>",
  ].join("\n");
}

/**
 * The small model's rewrite of `original`, cleaned, or null when it may not stand in for it: empty, cut off, not at most
 * `YAPGATE.keep` as long, or missing an image, a code block or a GitHub link the original has.
 */
export function acceptCondensed(original: string, raw: string | null | undefined): string | null {
  let text = (raw ?? "").trim();
  if (!text || raw!.length >= YAPGATE.maxChars) return null;
  const wrapped = /^```(?:markdown|md)?\n([\s\S]*)\n```$/.exec(text);
  if (wrapped) text = wrapped[1]!.trim();
  text = text.replace(/^<message>\s*|\s*<\/message>$/g, "").trim();
  if (!text || readWords(text) > readWords(original) * YAPGATE.keep) return null;
  return kept(original).every((k) => text.includes(k)) ? text : null;
}

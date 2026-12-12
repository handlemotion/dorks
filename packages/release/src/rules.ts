import { splitSummary } from "./index.ts";

/**
 * The house rule for changesets (docs/releasing.md): a short plain title that names the change people will notice, a blank line,
 * then one or two plain sentences. `checkSummary` returns what breaks it, for scripts/check-changesets.mjs; empty when it is fine.
 */

/** Titles are read in What's new on two lines of a narrow menu. */
export const TITLE_MAX = 64;

// Words that name an area or a kind of change, not the change: a title made only of these ("Sidebar", "Desktop sidebar",
// "Bug fixes") says where something changed but never what.
const VAGUE = new Set(
  "a an the and of to in on for with our some more various misc minor small big new app apps desktop mac iphone ios mobile web ui ux sidebar thread threads chat chats composer settings details panel page pages dork dorks worker workers fix fixes fixed bug bugs bugfix bugfixes improvement improvements improve improved update updates updated change changes changed tweak tweaks polish refactor cleanup release stuff things".split(
    " ",
  ),
);

// Words that rarely say anything a plain one would not.
const STOCK = /\b(seamless(ly)?|robust|leverag\w*|delv\w*|streamlin\w*|elevat\w*|empower\w*|supercharg\w*|game.?changer|cutting.?edge|effortless(ly)?|unlock\w*)\b/i;

export function checkSummary(summary: string): string[] {
  const { title, body, headline } = splitSummary(summary);
  const problems: string[] = [];
  const words = title.split(/\s+/).filter(Boolean);
  if (!title) return ["no title: start with a title line, then a blank line, then one or two sentences"];
  if (words.length < 3 || words.every((w) => VAGUE.has(w.toLowerCase().replace(/[^a-z]/g, ""))))
    problems.push(`title "${title}" is too vague: name the change people will notice ("Dorks are workspaces with their own Details panel", not "Sidebar")`);
  if (/^[\w' ]{1,24}:\s/.test(title)) problems.push(`title "${title}" starts with an area label: drop "${title.split(":")[0]}:" and say what changed`);
  if (title.length > TITLE_MAX) problems.push(`title is ${title.length} characters: keep it under ${TITLE_MAX + 1} so What's new shows it whole`);
  if (/#\d+|\bPR ?\d+|\bpull\/\d+/i.test(title)) problems.push(`title "${title}" has a PR number: the changelog links the PR itself`);
  if (/`|\b[\w-]+\/[\w./-]+|\b[\w-]+\.(?:tsx?|jsx?|mjs|cjs|json|md|mdx|rs|swift|toml|ya?ml|css|astro|sh)\b/.test(title))
    problems.push(`title "${title}" names code or a file: say what people see instead`);
  if (/[.:;]$/.test(title)) problems.push(`title "${title}" ends in punctuation: a title has none`);
  if (!body) problems.push("no sentences under the title: add a blank line, then one or two sentences on what changed and why it matters");
  if (/[—–]/.test(summary)) problems.push("has a dash (— or –): use a comma, a colon or a full stop");
  const stock = STOCK.exec(summary);
  if (stock) problems.push(`"${stock[0]}" is a stock word: say what it does plainly`);
  if (/^\s*headline:/im.test(summary) && !headline) problems.push("empty Headline: give 1-3 words that name the change, or drop the line");
  if (headline) {
    const n = headline.split(/\s+/).length;
    if (n > 3 || headline.length > 28 || /[.:;,&#`\/]/.test(headline))
      problems.push(`Headline "${headline}" should be 1-3 plain words with no punctuation, like "Composer" or "Dork profiles"`);
  }
  return problems;
}

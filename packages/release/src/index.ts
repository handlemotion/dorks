/**
 * The Mac app's releases: GitHub releases tagged `desktop-v<version>` (published by .github/workflows/desktop-release.yml) whose
 * assets are named `dorks-v<version><ext>`, and the release log Changesets writes for `@dorks/desktop` (apps/desktop/CHANGELOG.md).
 * The workflow's `releaseAssetNamePattern` (tauri-action syntax) and .changeset/config.json's `repo` cannot import this, so they
 * repeat the names.
 */
export const REPO = "handlemotion/dorks";
export const REPO_URL = `https://github.com/${REPO}`;
export const RELEASES_URL = `${REPO_URL}/releases`;
export const LATEST_RELEASE_URL = `${RELEASES_URL}/latest`;
/** Every release's notes, on the site (apps/site/src/pages/changelog.astro, built from apps/desktop/CHANGELOG.md). */
export const CHANGELOG_URL = "https://dorks.build/changelog";
/** The release is built for aarch64-apple-darwin only, with tauri.conf.json's `minimumSystemVersion`. */
export const REQUIREMENTS = "macOS 12 or later · Apple silicon";

export const releaseTag = (version: string) => `desktop-v${version}`;
export const releaseUrl = (version: string) => `${RELEASES_URL}/tag/${releaseTag(version)}`;

/** The disk image people download, and the signed bundle the in-app updater installs. */
export type AssetKind = ".dmg" | ".app.tar.gz";
export const assetName = (version: string, kind: AssetKind) => `dorks-v${version}${kind}`;
/** A release asset's public download URL (GitHub's CDN, not the rate-limited API). `repo` is `owner/name`. */
export const assetUrl = (version: string, kind: AssetKind, repo = REPO) => `https://github.com/${repo}/releases/download/${releaseTag(version)}/${assetName(version, kind)}`;

/** `0.12.1`, `v0.12.1` and `desktop-v0.12.1` all name the same release; anything else is not a version. */
export function parseVersion(value: string): string | null {
  const match = /^(?:desktop-)?v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(value);
  return match ? match[1]! : null;
}

/** One entry of a release: its title, the sentences under it (markdown) and its pull request, when the changelog links one. */
export type Change = { title: string; body: string; group: ChangeGroup; pr?: number; headline?: string };
/** The release's groups, named for people: Changesets' minor changes are "New", its patches "Fixes and polish". */
export type ChangeGroup = "Breaking changes" | "New" | "Fixes and polish";
const groupOf = (heading: string): ChangeGroup => (/major|breaking/i.test(heading) ? "Breaking changes" : /minor|new/i.test(heading) ? "New" : "Fixes and polish");
/** A release: `headline` is its title (the curated line under `## x.y.z`, else the changes' short labels joined, else its first change's title). */
export type Release = { version: string; headline: string; url: string; changes: Change[] };

/**
 * A change's headline in the old changelog format, one paragraph per change: the words before its colon when they make a short
 * title (`Comment on images: …`), else its first sentence. Changes written since 0.50.1 carry a title line of their own.
 */
export function headlineOf(text: string): string {
  const plain = text.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/`/g, "");
  const colon = plain.indexOf(": ");
  if (colon > 0 && colon <= 48) return plain.slice(0, colon);
  const sentence = /^(.+?[.!?])(?:\s|$)/.exec(plain)?.[1] ?? plain;
  return sentence.replace(/\.$/, "");
}

/**
 * A changeset's summary as this repo writes them (docs/releasing.md): a title line, a blank line, then one or two sentences. A
 * summary with no blank line after its first line is all title.
 */
export function splitSummary(summary: string): { title: string; body: string; headline?: string } {
  const [first = "", ...rest] = summary.trim().split("\n");
  // An optional last line, `Headline: Composer`: the 1-3 word label that names this change in its release's title.
  const lines = rest.filter((l) => !HEADLINE_LINE.test(l));
  const headline = rest.map((l) => HEADLINE_LINE.exec(l)?.[1]?.trim()).find(Boolean);
  return { title: first.trim(), body: lines.join("\n").trim(), ...(headline ? { headline } : {}) };
}
const HEADLINE_LINE = /^Headline:\s*(.*)$/i;

/** A release title is about this long at most (after `Dorks x.y.z: `). */
export const HEADLINE_MAX = 60;

const STOP = new Set("a an the and or of to in on for with by from at is are it its your you our this that so when now no longer instead again".split(" "));
const INTERNAL = /\b(release|releases|changelog|changesets?|tooling|pipeline|workflow|ci)\b/i;

/**
 * A 1-3 word label for a change without a `Headline:`. A symbol like "@" plus the leading verb names a feature ("Mention a worker
 * with @" is "@ mentions"); a fix is its first two plain words plus "fix" ("The help menu opens again" is "help menu fix"); anything
 * else is its first three plain words.
 */
export function labelOf(change: Pick<Change, "title" | "group" | "headline">): string {
  if (change.headline) return change.headline;
  const words = change.title
    .replace(/[`"'.,:;!?()]/g, "")
    .split(/\s+/)
    .filter(Boolean);
  const symbol = words.find((w) => !/[\p{L}\p{N}]/u.test(w));
  const plain = words.filter((w) => /[\p{L}\p{N}]/u.test(w) && !STOP.has(w.toLowerCase()));
  if (symbol && plain[0]) return `${symbol} ${plain[0].toLowerCase()}s`;
  if (change.group === "Fixes and polish") {
    const verb = plain.findIndex((w, i) => i > 0 && /^(stops?|keeps?|fails?|\w+s)$/i.test(w));
    return `${plain
      .slice(0, Math.min(verb < 0 ? 2 : verb, 2))
      .join(" ")
      .toLowerCase()} fix`.trim();
  }
  return plain.slice(0, 3).join(" ").toLowerCase();
}

/**
 * The release's title from its changes' short labels, up to three, each 1-3 words, as `A, B & C`. A change without a `Headline:` gets
 * a label from its title. Order: breaking changes, then user-facing new features, then fixes, then internal ones (release tooling).
 * Labels that would run past `max` characters are dropped from the end. With no changes it is undefined.
 */
export function releaseHeadline(changes: Change[], max = HEADLINE_MAX): string | undefined {
  // With no explicit labels at all (changelogs before they existed) the first change's title names the release.
  if (!changes.some((c) => c.headline)) return changes[0]?.title;
  const rank = (c: Change) => (c.group === "Breaking changes" ? 0 : INTERNAL.test(c.title) ? 3 : c.group === "New" ? 1 : 2);
  const ranked = changes.map((c, i) => ({ c, i })).sort((x, y) => rank(x.c) - rank(y.c) || x.i - y.i);
  const picked = [...new Set(ranked.map(({ c }) => labelOf(c)).filter(Boolean))].slice(0, 3);
  const join = (l: string[]) => (l.length < 2 ? l.join("") : `${l.slice(0, -1).join(", ")} & ${l.at(-1)}`);
  while (picked.length > 1 && join(picked).length > max) picked.pop();
  return picked.length > 0 ? join(picked) : changes[0]?.title;
}

const sections = (markdown: string) =>
  markdown
    .split(/^## /m)
    .slice(1)
    .map((section) => {
      const [heading = "", ...lines] = section.split("\n");
      return { version: heading.trim(), lines };
    });

// The old entry line (@changesets/changelog-github): `- [#224](…) [\`47c9460\`](…) Thanks [@someone](…)! - The text.`
const OLD_ENTRY = /^- (?:\[#(\d+)\]\([^)]*\) )?(?:\[`[0-9a-f]+`\]\([^)]*\) )?(?:Thanks \[@[^\]]*\]\([^)]*\)! - )?(.*)$/;
// The entry .changeset/changelog.mjs writes: `- **The title**`, then its sentences indented, ending with `([#916](…))`.
const NEW_ENTRY = /^- \*\*(.+)\*\*(.*)$/;
// The short label rides on the entry's first line, hidden from readers: `- **The title** <!-- headline: Composer -->`.
export const HEADLINE_COMMENT = /\s*<!-- headline: (.+?) -->/;
const PR_LINK = /\s*\(\[#(\d+)\]\([^)]*\)\)\s*$/;

function parseEntry(lines: string[], group: ChangeGroup): Change {
  const [first = "", ...more] = lines;
  const rest = more
    .map((l) => l.replace(/^ {2}/, ""))
    .join("\n")
    .trim();
  const fresh = NEW_ENTRY.exec(first);
  if (fresh) {
    const label = HEADLINE_COMMENT.exec(fresh[2]!);
    let body = [fresh[2]!.replace(HEADLINE_COMMENT, "").trim(), rest].filter(Boolean).join("\n\n");
    const pr = PR_LINK.exec(body);
    if (pr) body = body.slice(0, pr.index).trim();
    return { title: fresh[1]!.trim(), body, group, ...(pr ? { pr: Number(pr[1]) } : {}), ...(label ? { headline: label[1]!.trim() } : {}) };
  }
  const old = OLD_ENTRY.exec(first);
  const text = [old?.[2] ?? first.slice(2), rest].filter(Boolean).join("\n\n");
  const title = headlineOf(text);
  // The words after the title: past its colon (`Comment on images: you can…`), or after its first sentence.
  const after = text.startsWith(`${title}: `) ? text.slice(title.length + 2) : text.startsWith(title) ? text.slice(title.length).replace(/^[.!?]\s*/, "") : text;
  const body = after.charAt(0).toUpperCase() + after.slice(1);
  return { title, body, group, ...(old?.[1] ? { pr: Number(old[1]) } : {}) };
}

/** A section's parts: the curated title (the paragraph between `## x.y.z` and its first heading or change, if any) and its changes. */
function parseSection(lines: string[]): { title: string | null; changes: Change[] } {
  const lead: string[] = [];
  const entries: { lines: string[]; group: ChangeGroup }[] = [];
  let started = false;
  let entry: string[] | null = null;
  let group: ChangeGroup = "Fixes and polish";
  for (const line of lines) {
    if (line.startsWith("- ")) {
      entries.push({ lines: (entry = [line]), group });
      started = true;
    } else if (line.startsWith("#")) {
      started = true;
      group = groupOf(line);
      entry = null; // a heading ends the change before it
    } else if (!started) {
      if (line.trim()) lead.push(line.trim());
    } else {
      entry?.push(line);
    }
  }
  const changes = entries.map((e) => parseEntry(e.lines, e.group));
  return { title: lead.length > 0 ? lead.join(" ") : null, changes };
}

/** The releases in `markdown`, newest first. Changesets lists minor changes first, so with no curated title the first new feature names the release. */
export function parseChangelog(markdown: string): Release[] {
  const releases: Release[] = [];
  for (const { version, lines } of sections(markdown)) {
    if (!/^\d+\.\d+\.\d+/.test(version)) continue;
    const { title, changes } = parseSection(lines);
    const headline = title ?? releaseHeadline(changes);
    if (headline) releases.push({ version, headline, url: releaseUrl(version), changes });
  }
  return releases;
}

/** The title of `## <version>` in `markdown` (for the GitHub release's name); null when there is no such section. */
export function releaseTitle(markdown: string, version: string): string | null {
  return parseChangelog(markdown).find((r) => r.version === version)?.headline ?? null;
}

/**
 * The body of `## <version>` in `markdown`, without its curated title (the GitHub release's name carries it), for the GitHub release
 * and the updater's notes; null when there is no such section.
 */
export function releaseNotes(markdown: string, version: string): string | null {
  const section = sections(markdown).find((s) => s.version === version);
  if (!section) return null;
  const first = section.lines.findIndex((l) => l.startsWith("#") || l.startsWith("- "));
  return (first < 0 ? section.lines : section.lines.slice(first)).join("\n").replace(new RegExp(HEADLINE_COMMENT, "g"), "").trim();
}

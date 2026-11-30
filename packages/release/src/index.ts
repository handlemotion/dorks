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
export const CHANGELOG_URL = `${REPO_URL}/blob/main/apps/desktop/CHANGELOG.md`;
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

export type Release = { version: string; headline: string; url: string };

// A changeset line (@changesets/changelog-github): `- [#224](…) [\`47c9460\`](…) Thanks [@someone](…)! - The text.` The links
// before the text are optional.
const ENTRY = /^- (?:\[#\d+\]\([^)]*\) )?(?:\[`[0-9a-f]+`\]\([^)]*\) )?(?:Thanks \[@[^\]]*\]\([^)]*\)! - )?(.*)$/;

/** A change's headline: the words before its colon when they make a short title (`Comment on images: …`), else its first sentence. */
export function headlineOf(text: string): string {
  const plain = text.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/`/g, "");
  const colon = plain.indexOf(": ");
  if (colon > 0 && colon <= 48) return plain.slice(0, colon);
  const sentence = /^(.+?[.!?])(?:\s|$)/.exec(plain)?.[1] ?? plain;
  return sentence.replace(/\.$/, "");
}

const sections = (markdown: string) =>
  markdown
    .split(/^## /m)
    .slice(1)
    .map((section) => {
      const [heading = "", ...lines] = section.split("\n");
      return { version: heading.trim(), lines };
    });

/** The releases in `markdown`, newest first: each `## x.y.z` with its first change (Changesets puts minor changes first). */
export function parseChangelog(markdown: string): Release[] {
  const releases: Release[] = [];
  for (const { version, lines } of sections(markdown)) {
    if (!/^\d+\.\d+\.\d+/.test(version)) continue;
    const first = lines.find((l) => l.startsWith("- "));
    const text = first ? ENTRY.exec(first)?.[1] : undefined;
    if (text) releases.push({ version, headline: headlineOf(text), url: releaseUrl(version) });
  }
  return releases;
}

/** The body of `## <version>` in `markdown`, for the GitHub release and the updater's notes; null when there is no such section. */
export function releaseNotes(markdown: string, version: string): string | null {
  const section = sections(markdown).find((s) => s.version === version);
  return section ? section.lines.join("\n").trim() : null;
}

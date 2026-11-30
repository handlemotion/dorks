import { assetName, parseVersion, releaseTag, REPO } from "@dorks/release";

// The Mac app's GitHub releases, read by the edge Worker for /download and by the site's build for the version and size shown
// under the download buttons.

export interface MacRelease {
  version: string;
  /** The .dmg's direct download URL (github.com/.../releases/download/...). */
  url: string;
  name: string;
  size: number;
}

interface GitHubRelease {
  tag_name: string;
  draft: boolean;
  assets: { name: string; size: number; browser_download_url: string }[];
}

/** `version` is a version or "latest". null when GitHub has no such published release or it carries no .dmg. Throws when GitHub can't be reached. */
export async function fetchMacRelease(version: string): Promise<MacRelease | null> {
  const path = version === "latest" ? "releases/latest" : `releases/tags/${releaseTag(version)}`;
  const response = await fetch(`https://api.github.com/repos/${REPO}/${path}`, {
    headers: { Accept: "application/vnd.github+json", "User-Agent": "dorks.build", "X-GitHub-Api-Version": "2022-11-28" },
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`GitHub answered ${response.status} for ${path}`);
  const release = (await response.json()) as GitHubRelease;
  const releaseVersion = parseVersion(release.tag_name);
  // Prefer the dorks-v<version>.dmg name; earlier releases were named Dorks_<version>_aarch64.dmg.
  const dmg = release.assets.find((a) => releaseVersion && a.name === assetName(releaseVersion, ".dmg")) ?? release.assets.find((a) => a.name.endsWith(".dmg"));
  if (release.draft || !releaseVersion || !dmg) return null;
  return { version: releaseVersion, url: dmg.browser_download_url, name: dmg.name, size: dmg.size };
}

export function formatSize(bytes: number): string {
  return `${Math.round(bytes / 1_000_000)} MB`;
}

#!/usr/bin/env node
// Writes the updater's latest.json for one release: `node scripts/updater-manifest.mjs <signature file> <out file>`.
//
// The release workflow writes it instead of tauri-action, whose latest.json points at api.github.com asset URLs: those count
// against GitHub's 60 requests an hour per IP for unauthenticated API calls, so an office of Dorks users behind one address
// could fail to download an update. The public download URL used here is served from GitHub's CDN with no such limit.
//
// GITHUB_REPOSITORY (owner/name) names the repository; the version and notes come from package.json and CHANGELOG.md, the
// same as the release itself.
import { readFileSync, writeFileSync } from "node:fs";
import { assetUrl } from "@dorks/release";
import { notesFor } from "@dorks/release/node";

const [sigPath, outPath] = process.argv.slice(2);
const repo = process.env.GITHUB_REPOSITORY;
if (!sigPath || !outPath || !repo) {
  console.error("usage: GITHUB_REPOSITORY=owner/name node scripts/updater-manifest.mjs <signature file> <out file>");
  process.exit(1);
}
const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const signature = readFileSync(sigPath, "utf8").trim();
// The signature is base64 of a minisign file; its trusted comment names the version it was signed for, which the app checks
// against the manifest's version. Refuse to publish a manifest the app would reject.
if (!Buffer.from(signature, "base64").toString("utf8").includes(`\tversion:${version}`)) {
  console.error(`updater-manifest: ${sigPath} is not signed for version ${version}`);
  process.exit(1);
}
const notes = notesFor(version);
if (notes === null) {
  console.error(`updater-manifest: no "## ${version}" in CHANGELOG.md`);
  process.exit(1);
}
const platform = { signature, url: assetUrl(version, ".app.tar.gz", repo) };
const manifest = {
  version,
  notes,
  pub_date: new Date().toISOString(),
  // `darwin-aarch64-app` is what updater 2.10+ looks up first; `darwin-aarch64` is the fallback older apps read.
  platforms: { "darwin-aarch64-app": platform, "darwin-aarch64": platform },
};
writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`updater-manifest: ${outPath} for Dorks ${version}`);

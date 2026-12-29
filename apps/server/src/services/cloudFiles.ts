import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, join } from "node:path";
import { safeFileName } from "@dorks/shared";
import { fail, type App } from "../app";
import { cloudAccount } from "./cloudAccount";

// A file a dork shared (`file_share`), saved on this Mac. The app's web view cannot download, so the companion reads the file from
// Dorks Cloud with the account's session, puts it in Downloads and shows it in Finder.

export async function saveCloudFile(app: App, orgId: string, fileId: string, rawName: string, dir = join(homedir(), "Downloads")): Promise<{ path: string }> {
  if (!/^[\w-]{1,128}$/.test(orgId) || !/^[0-9a-f]{32}$/.test(fileId)) fail("invalid", "Not a shared file");
  const res = await cloudAccount.request(app, `/v1/orgs/${encodeURIComponent(orgId)}/api/files/${fileId}`, {});
  if (res.status === 404) fail("not_found", "This file is no longer available");
  if (!res.ok) fail("failed", "Dorks Cloud could not send this file. Try again.");
  const path = await writeNew(dir, safeFileName(rawName), new Uint8Array(await res.arrayBuffer()));
  if (process.platform === "darwin") {
    // Marked as downloaded, like a browser's: macOS checks it before it opens an app or a script from it.
    const mark = `0081;${Math.floor(Date.now() / 1000).toString(16)};Dorks;`;
    execFile("/usr/bin/xattr", ["-w", "com.apple.quarantine", mark, path], () => execFile("/usr/bin/open", ["-R", path], () => {}));
  }
  return { path };
}

/** Writes under a name nothing has yet: "plan.md", then "plan (1).md", never over the user's file. */
async function writeNew(dir: string, name: string, bytes: Uint8Array): Promise<string> {
  await mkdir(dir, { recursive: true });
  const ext = extname(name);
  for (let n = 0; n < 1000; n++) {
    const path = join(dir, n ? `${name.slice(0, name.length - ext.length)} (${n})${ext}` : name);
    try {
      await writeFile(path, bytes, { flag: "wx" });
      return path;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") fail("failed", "Could not save to your Downloads folder");
    }
  }
  return fail("failed", "Your Downloads folder has too many files with this name");
}

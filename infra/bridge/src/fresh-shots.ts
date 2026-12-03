import { statSync } from "node:fs";
import { join } from "node:path";

// Screenshots must show the work as it is (docs/autonomy.md, "Fresh screenshots"). The bridge notes when each image it shared went out
// (`image.share`, from the `screenshot_share` tool); at the end of a turn, an image in the agent's final answer that was shared before
// the turn's last change to a file is a picture of something that no longer exists, and the Stop hook sends the agent back to take a
// new one. Ids this bridge did not share (an older bridge, another session) are left alone.

const sharedAt = new Map<string, number>();
const MAX_KEPT = 500;

/** An image went out now. */
export function noteShared(id: string, at = Date.now()) {
  sharedAt.delete(id);
  sharedAt.set(id, at);
  if (sharedAt.size > MAX_KEPT) sharedAt.delete(sharedAt.keys().next().value!);
}

/** The newest modification time (ms) of the given files under `workDir`; 0 when none can be read (deleted files have none). */
export function newestChange(workDir: string, files: string[]): number {
  let newest = 0;
  for (const f of files) {
    if (IMAGE_FILE.test(f)) continue; // a screenshot saved in the repo is not a change to what it shows
    try {
      newest = Math.max(newest, statSync(join(workDir, f)).mtimeMs);
    } catch {
      /* deleted, or not readable as this user */
    }
  }
  return newest;
}

export const IMAGE_FILE = /\.(png|jpe?g|webp|gif)$/i;

const imageIds = (message: string) => [...new Set([...message.matchAll(/dorks-image:([A-Za-z0-9_-]+)/g)].map((m) => m[1]!))];
const before = (id: string, changedAt: number) => {
  const at = sharedAt.get(id);
  return at !== undefined && at < changedAt;
};

/** The images in a final message that were shared before `changedAt`, in the order they appear. */
export function staleImages(message: string, changedAt: number): string[] {
  return changedAt ? imageIds(message).filter((id) => before(id, changedAt)) : [];
}

/** How many images in a final message are not older than `changedAt` (one this bridge did not share counts). */
export function freshImageCount(message: string, changedAt: number): number {
  return imageIds(message).filter((id) => !changedAt || !before(id, changedAt)).length;
}

/** What the Stop hook tells an agent whose turn made a visual change (verify.ts, the judge) and whose answer shows no image of it. */
export const UNSHOWN_REASON = [
  "This turn changed what the user sees, and your answer shows no screenshot of it: the user reviews visual work by looking at it.",
  "Take one now with the dorks `screenshot_share` tool (`url` on the running app's port; a stopped build service on that port starts by itself),",
  "look at it, fix what is wrong, and put the image line it returns in your answer.",
].join(" ");

/** What the Stop hook tells an agent whose answer shows screenshots older than its last change. */
export function staleReason(count: number): string {
  return [
    `${count === 1 ? "A screenshot" : `${count} screenshots`} in your answer ${count === 1 ? "was" : "were"} taken before your last change, so ${count === 1 ? "it shows" : "they show"} work that no longer looks like that.`,
    "Take new ones of what you changed now (`screenshot_share` with a `url`, or a fresh Playwright capture), look at them, and put those in your answer instead of the old ones.",
  ].join(" ");
}

import { Directory, File, Paths } from "expo-file-system";
import { useCallback, useSyncExternalStore } from "react";
import { dropLaunchCache, readLaunchCache } from "./launchCache";

/**
 * An attached image: `uri` once its file is ready (a photo ticked in the sheet shows at once, before it), `asset` its library id when
 * picked there, `id` once uploaded, `file` the draft's own copy of it.
 */
export type DraftImage = { key: string; uri?: string; name: string; mime: string; asset?: string; id?: string; failed?: boolean; file?: string };
export type Draft = { text: string; images: DraftImage[] };

const EMPTY: Draft = { text: "", images: [] };

/**
 * What is written but not sent in each message box, by account and key (a chat's id, `new.<workspace>` for New worker). A store of its
 * own, outside the screens, so leaving one never drops its draft and an upload that ends later still lands in the draft it belongs to.
 * Saved on every change in the documents directory: iOS may empty the cache and temporary ones, where picked photos also start out.
 */
const drafts = new Map<string, { value: Draft; listeners: Set<() => void> }>();
const swept = new Set<string>();

const root = () => new Directory(Paths.document, "drafts");
const safe = (name: string) => name.replace(/[^\w.-]/g, "_");
const draftFile = (userId: string, key: string) => new File(root(), safe(userId), `${safe(key)}.json`);
const imagesDir = (userId: string) => new Directory(root(), safe(userId), "images");

function parse(raw: unknown): Draft {
  const saved = (raw ?? {}) as Partial<Draft>;
  return {
    text: typeof saved.text === "string" ? saved.text : "",
    images: Array.isArray(saved.images) ? saved.images.filter((i) => !!i && typeof i.key === "string" && typeof i.name === "string" && typeof i.mime === "string") : [],
  };
}

function load(userId: string, key: string): Draft {
  if (!key) return EMPTY;
  sweep(userId);
  try {
    const file = draftFile(userId, key);
    if (!file.exists) return loadLegacyImages(userId, key);
    const saved = parse(JSON.parse(file.textSync()));
    // The app's directories move when it updates, so the copy's address is worked out on each read.
    const images = saved.images.map((i) => {
      const copy = i.file ? new File(imagesDir(userId), i.file) : undefined;
      return { ...i, uri: copy?.exists ? copy.uri : undefined };
    });
    return { text: saved.text, images: images.filter((i) => i.id || i.uri) };
  } catch {
    return EMPTY;
  }
}

/** Images attached before drafts were kept here (the launch cache): the uploaded ones still send. */
function loadLegacyImages(userId: string, key: string): Draft {
  const name = `draft-images-${key}`;
  const { images } = parse({ images: readLaunchCache(userId, name) });
  if (!images.length) return EMPTY;
  dropLaunchCache(userId, name);
  const draft = { text: "", images: images.filter((i) => i.id).map((i) => keepCopy(userId, i)) };
  save(userId, key, draft);
  return draft;
}

function save(userId: string, key: string, { text, images }: Draft) {
  if (!key) return;
  try {
    const file = draftFile(userId, key);
    const kept = images.filter((i) => i.id || i.file).map(({ uri: _uri, failed: _failed, ...rest }) => rest);
    if (!text && !kept.length) {
      if (file.exists) file.delete();
      return;
    }
    if (!file.exists) file.create({ intermediates: true });
    file.writeSync(JSON.stringify({ text, images: kept }));
  } catch {
    // Storage full: the draft still holds for as long as the app runs.
  }
}

/** Copies an image's file next to the draft, once it has one. */
function keepCopy(userId: string, image: DraftImage): DraftImage {
  if (!image.uri || image.file) return image;
  try {
    const dir = imagesDir(userId);
    if (!dir.exists) dir.create({ intermediates: true });
    const name = `${safe(image.key)}${/\.\w+$/.exec(image.uri)?.[0] ?? ""}`;
    new File(image.uri).copySync(new File(dir, name), { overwrite: true });
    return { ...image, file: name };
  } catch {
    return image;
  }
}

/** Once per run, before any draft is read: deletes the image copies no saved draft names (sent or removed). */
function sweep(userId: string) {
  if (swept.has(userId)) return;
  swept.add(userId);
  try {
    const images = imagesDir(userId);
    if (!images.exists) return;
    const named = new Set<string>();
    for (const entry of images.parentDirectory.list()) {
      if (entry instanceof File) for (const i of parse(JSON.parse(entry.textSync())).images) if (i.file) named.add(i.file);
    }
    for (const entry of images.list()) if (entry instanceof File && !named.has(entry.name)) entry.delete();
  } catch {
    // Left for the next launch.
  }
}

function entry(userId: string, key: string) {
  const id = `${userId}:${key}`;
  let found = drafts.get(id);
  if (!found) drafts.set(id, (found = { value: load(userId, key), listeners: new Set() }));
  return found;
}

export const getDraft = (userId: string, key: string) => entry(userId, key).value;

/** Changes a draft and saves it. `hold`: the saved copy stays as it was until `saveDraft` (a send that may yet fail, or the app close). */
export function updateDraft(userId: string, key: string, next: (now: Draft) => Partial<Draft>, hold = false) {
  const draft = entry(userId, key);
  const change = next(draft.value);
  draft.value = { ...draft.value, ...change, ...(change.images ? { images: change.images.map((i) => keepCopy(userId, i)) } : {}) };
  if (!hold) save(userId, key, draft.value);
  for (const listener of draft.listeners) listener();
}

export const setDraftText = (userId: string, key: string, text: string) => {
  if (getDraft(userId, key).text !== text) updateDraft(userId, key, () => ({ text }));
};

export const saveDraft = (userId: string, key: string) => save(userId, key, getDraft(userId, key));

/** A message that did not go, back in its box above anything written since. */
export const putBack = (sent: string, now: string) => (now.trim() && now !== sent ? [sent, now].filter(Boolean).join("\n") : sent);

export function useDraft(userId: string, key: string): Draft {
  const subscribe = useCallback(
    (listener: () => void) => {
      const { listeners } = entry(userId, key);
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    [userId, key],
  );
  return useSyncExternalStore(subscribe, () => entry(userId, key).value);
}

/** Signed out: nothing of the account stays on the device. */
export function clearDrafts() {
  drafts.clear();
  swept.clear();
  try {
    const dir = root();
    if (dir.exists) dir.delete();
  } catch {
    // Nothing to clear.
  }
}

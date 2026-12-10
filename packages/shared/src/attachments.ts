/**
 * Images a member attaches to a message (docs/crew.md): the web puts each in the message text as `![name](dorks-image:<id>)`, and
 * whatever runs the dork loads it before the model sees the message. One reading for every runtime: the box bridge (infra/bridge
 * claude.ts `userContent`, as Anthropic blocks) and the Pi brain (apps/cloud brain.ts, as pi-ai image parts).
 */

/** An image the owner attached, as the backend stores it: its type and base64 data. */
export type LoadedImage = { mime: string; data: string };

/** `![name](dorks-image:<id>)`: how the web puts an attached image in a message. */
export const ATTACHED = /!\[([^\]]*)\]\(\s*dorks-image:([0-9a-f]{32})\s*\)/g;

/**
 * The message with its attachments loaded: the text with each image line as "[Image N: name]" (or a note when it could not be loaded)
 * and the images, in order, that N counts. Null when nothing is attached or there is nothing to load with: the text goes as it is.
 */
export async function attachedImages(text: string, load?: (id: string) => Promise<LoadedImage | null>): Promise<{ text: string; images: (LoadedImage & { label: string })[] } | null> {
  const refs = [...text.matchAll(ATTACHED)];
  if (!refs.length || !load) return null;
  const images: (LoadedImage & { label: string })[] = [];
  let n = 0;
  const loaded = await Promise.all(refs.map((m) => load(m[2]!).catch(() => null)));
  const body = text.replace(ATTACHED, (_all, name: string) => {
    const img = loaded[n++];
    const label = name.trim() || "image";
    if (!img) return `[${label}: attached, but it could not be loaded]`;
    images.push({ ...img, label });
    return `[Image ${images.length}: ${label}]`;
  });
  return { text: body.trim() || "(see the attached images)", images };
}

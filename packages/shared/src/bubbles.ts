/**
 * How a dork's reply becomes the messages it sends, in one place: the web thread draws its bubbles with it, the cloud brain decides what
 * it said with it, and the brain evals score the bubbles a reply makes.
 */

/**
 * A reply that says nothing (docs/research/always-on-agents.md): `(pass)` or `NOTHING NEW` alone. The app draws nothing for it, and a
 * turn that ends on one does not mark the chat unread.
 */
export const SILENT_REPLY = /^\s*(\(pass\)|NOTHING NEW)\s*$/;

/**
 * A dork's text as the messages it sends: a line of `---` alone splits it (its guidance writes 1 to 3 short messages that way); else
 * short paragraphs are separate bubbles, the way a friend texts, and anything with code, lists, tables or headings stays one message. A
 * silent reply, or no text at all (a tool call's), is no bubble.
 */
export function toBubbles(text: string): string[] {
  if (SILENT_REPLY.test(text) || !text.trim()) return [];
  const sent = text
    .split(/^\s*---\s*$/m)
    .map((p) => p.trim())
    .filter(Boolean);
  if (sent.length > 1) return sent;
  if (/```|^\s*([-*+]|\d+\.)\s|^\s*#|^\s*\|/m.test(text)) return [text];
  const parts = text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
  return parts.length > 1 && parts.length <= 4 ? parts : [text];
}

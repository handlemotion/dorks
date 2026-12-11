/** The most a title holds (the bridge's `title` frame and the sessions table agree). */
export const TITLE_MAX = 120;

/**
 * A worker's title until its generated name arrives: the first line of its first message. A line longer than `max` is cut at the
 * last whole word that fits and ends with an ellipsis, never mid-word (a single word longer than that is cut where it must be).
 */
export function titleFromMessage(message: string, max = TITLE_MAX): string {
  const line = (message.split("\n").find((l) => l.trim()) ?? "").replace(/\s+/g, " ").trim();
  if (line.length <= max) return line;
  const cut = line.slice(0, max - 1);
  // The character after the cut says whether it fell between words.
  const whole = /\s/.test(line[max - 1]!) ? cut : cut.slice(0, Math.max(cut.lastIndexOf(" "), 0));
  return `${(whole.length >= max / 2 ? whole : cut).replace(/[\s.,;:([{–—-]+$/, "")}…`;
}

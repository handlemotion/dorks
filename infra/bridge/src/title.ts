// Names a dork after its first message with the small model beside the agent (its `oneShot`: Haiku for Claude, the lightest model the
// Codex account lists). Never in the agent's session, so nothing of it reaches the transcript.

export function titlePrompt(message: string): string {
  return [
    "Name this coding chat. Reply with the name only: 5 to 7 words, sentence case, plain words that say what the task is.",
    "No quotes, no trailing period, no emoji, no preamble.",
    "",
    "<message>",
    message.slice(0, 4000),
    "</message>",
  ].join("\n");
}

/** The model's reply as a title: first non-empty line, no wrapping quotes or trailing period. Empty when unusable. */
export function cleanTitle(raw: string): string {
  const line =
    raw
      .split("\n")
      .map((l) => l.trim())
      .find(Boolean) ?? "";
  let t = line.replace(/\s+/g, " ").replace(/^(title|name)\s*:\s*/i, "");
  t = t
    .replace(/^["'`*“‘#\s]+|["'`*”’\s]+$/g, "")
    .replace(/[.!。]+$/, "")
    .trim();
  const words = t.split(" ").filter(Boolean);
  if (!words.length || words.length > 10 || t.length > 80) return "";
  return t.charAt(0).toUpperCase() + t.slice(1);
}

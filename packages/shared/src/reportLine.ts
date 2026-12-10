// A worker's report starts with how it went ("Done: added the table."), but its card already says so beside its name: the card's
// line drops that lead so "Done" is not said twice (web ChatBlock.tsx SessionCard, the iPhone's worker cards).

/** The report's line without a leading "Done:" (or "Finished:"), its first letter raised; the line itself when there is none. */
export function withoutDoneLead(line: string): string {
  const rest = line.replace(/^(done|finished)\s*[:.\u2013\u2014-]\s*/i, "");
  return rest && rest !== line ? rest[0]!.toUpperCase() + rest.slice(1) : line;
}

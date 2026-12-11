import type { DorkState, FaceState } from "@dorks/shared";

// A dork's or worker's status as its face shows it (the desktop's apps/web/src/components/DorkIcon.tsx dorkIconState).

export const DORK_STATE_LABEL: Record<FaceState, string> = {
  attention: "Needs attention",
  asking: "Needs attention, still working",
  working: "Working",
  unread: "Unread",
  awake: "Awake",
  error: "Error",
  asleep: "Asleep",
};

/** The face each lifecycle state shows when nothing else (attention, unread) takes over. */
const BY_STATE: Partial<Record<DorkState, FaceState>> = { creating: "working", waking: "working", working: "working", idle: "awake", error: "error" };

/** Attention first (moving while the turn still runs), then movement, then an unread finished turn on an awake or sleeping dork (the desktop's rule). */
export function dorkFaceState(state: DorkState | undefined, opts: { attention?: boolean; unread?: boolean } = {}): FaceState {
  const base = (state && BY_STATE[state]) ?? "asleep";
  if (opts.attention) return base === "working" ? "asking" : "attention";
  if (opts.unread && (base === "awake" || base === "asleep")) return "unread";
  return base;
}

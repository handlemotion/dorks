import { MAC_STAGE_LABELS, resizeLine, type DorkState, type FaceState, type MacStage, type Resizing } from "@dorks/shared";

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

/** Attention first (moving while the turn still runs), then movement, then an unread finished turn on an awake dork (the desktop's rule). */
export function dorkFaceState(state: DorkState | undefined, opts: { attention?: boolean; unread?: boolean } = {}): FaceState {
  const base = (state && BY_STATE[state]) ?? "asleep";
  if (opts.attention) return base === "working" ? "asking" : "attention";
  if (opts.unread && base === "awake") return "unread";
  return base;
}

export type HeaderStatusInfo = { label: string; moving?: boolean; failed?: boolean };

/** Concise status shown under the chat name in the iOS header (mirrors AgentStatus's describeDork for a compact top subtitle). */
export function headerStatusOf(chat: { state?: DorkState; needsAttention?: boolean; macStage?: MacStage; resizing?: Resizing | null }): HeaderStatusInfo {
  const { state, needsAttention, macStage, resizing } = chat;
  if (resizing && state !== "error") return { label: resizeLine(resizing), moving: true };
  if (macStage && (state === "creating" || state === "waking")) return { label: `${MAC_STAGE_LABELS[macStage]}…`, moving: true };
  if (needsAttention) return { label: "Needs you", moving: state === "working" || state === "creating" || state === "waking" };
  switch (state) {
    case "creating":
      return { label: "Starting up", moving: true };
    case "waking":
      return { label: "Waking up", moving: true };
    case "working":
      return { label: "Working", moving: true };
    case "idle":
      return { label: "Awake" };
    case "sleeping":
      return { label: "Sleeping" };
    case "error":
      return { label: "Ran into a problem", failed: true };
    default:
      return { label: "Connecting…", moving: true };
  }
}

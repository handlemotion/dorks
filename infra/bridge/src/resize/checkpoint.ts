import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";
import { MACHINE_MEMORY_GB, resizeStep, type MachineType, type ResizeStep } from "@dorks/shared";

// What a resize leaves on disk for the bridge that starts on the new machine (docs/resize.md). The home directory is the only thing
// Boat keeps across a resume on another size, so the turn is saved here before the box stops.

/** The state directory's resize file, next to messages.log. */
export const checkpointPath = (stateDir: string) => join(stateDir, "resize.json");

export interface Checkpoint {
  v: 1;
  at: number;
  /** The machine it was written on: a different one means the box really restarted. Null where /proc has none (a Mac). */
  bootId: string | null;
  direction: "grow" | "shrink";
  to: MachineType;
  /** An agent turn was running. */
  turn: boolean;
  /** The user message of the running turn, when the bridge knows it. */
  text?: string;
  /** The command that was about to run, when the bridge knows it. */
  step?: ResizeStep;
  /** The agent session, for a Worker that no longer remembers it. */
  sessionId?: string;
}

export function bootId(): string | null {
  try {
    return readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim() || null;
  } catch {
    return null;
  }
}

/** Written and fsynced: the box can stop a moment later. Throws when the disk refuses; the caller logs it and goes on. */
export function writeCheckpoint(path: string, cp: Checkpoint) {
  mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
  const fd = openSync(path, "w", 0o600); // it holds the user's message
  try {
    writeSync(fd, JSON.stringify(cp));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** A checkpoint older than this was for a resize that never happened (it was called off and the bridge died before it heard): ignored. */
export const CHECKPOINT_MAX_AGE_MS = 30 * 60_000;

/** The saved checkpoint, or null when there is none, it is not one this bridge wrote, or it is too old to be about this start. */
export function readCheckpoint(path: string, now = Date.now()): Checkpoint | null {
  try {
    const v = JSON.parse(readFileSync(path, "utf8")) as Partial<Checkpoint> | null;
    if (!v || v.v !== 1 || typeof v.at !== "number" || typeof v.turn !== "boolean") return null;
    if (now - v.at > CHECKPOINT_MAX_AGE_MS) return null;
    if ((v.direction !== "grow" && v.direction !== "shrink") || !v.to || !(v.to in MACHINE_MEMORY_GB)) return null;
    const step = resizeStep.safeParse(v.step);
    return {
      v: 1,
      at: v.at,
      bootId: typeof v.bootId === "string" ? v.bootId : null,
      direction: v.direction,
      to: v.to,
      turn: v.turn,
      ...(typeof v.text === "string" ? { text: v.text } : {}),
      ...(step.success ? { step: step.data } : {}),
      ...(typeof v.sessionId === "string" ? { sessionId: v.sessionId } : {}),
    };
  } catch {
    return null;
  }
}

export const removeCheckpoint = (path: string) => rmSync(path, { force: true });

/** The most of the user's message the continuation repeats. */
const MAX_TEXT = 2000;

/**
 * What the agent is told on the new machine. It reads as a note from the system, not from the user: the bridge writes it the way it
 * writes a notification, so the chat shows no bubble for it. `includeText`: the session could not be resumed, so the request being
 * worked on may not be in its transcript.
 */
export function continuationPrompt(cp: Pick<Checkpoint, "to" | "step" | "text">, includeText = false): string {
  const moved = `This machine was just moved to one with ${MACHINE_MEMORY_GB[cp.to]} GB of memory, which restarted it. Running processes, background jobs, dev servers and /tmp are gone; files on disk are kept.`;
  const paragraphs = [moved];
  if (includeText && cp.text) paragraphs.push(`The request you were working on:\n\n${cp.text.slice(0, MAX_TEXT)}`);
  const command = cp.step?.command;
  if (command === undefined) paragraphs.push("A command may have been cut off: check its result and run it again if needed. Then carry on with what you were doing.");
  // A command with a line break or a backtick would break an inline quote: it goes in a block of its own.
  else if (/[\n`]/.test(command)) paragraphs.push("The command below had not run yet: run it again.", `\`\`\`\n${command}\n\`\`\``, "Then carry on with what you were doing.");
  else paragraphs.push(`The command \`${command}\` had not run yet: run it again. Then carry on with what you were doing.`);
  // One paragraph unless something longer had to be set apart.
  return paragraphs.length === 2 && !includeText ? paragraphs.join(" ") : paragraphs.join("\n\n");
}

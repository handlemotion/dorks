import { heavyStep } from "@dorks/core/resize";
import { turnDeathReason, type TurnDeath } from "@dorks/shared";
import { appendFileSync, closeSync, fsyncSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";
import { bootId } from "./resize/checkpoint";

// A turn that dies must never be silent (docs/turn-recovery.md). While a turn runs, the bridge keeps a small file about it on disk.
// The file outlives the agent, the bridge and the machine, so whichever of them goes, the next thing that starts finds a turn that
// never ended: the bridge restarts the agent on its session and tells it to carry on, a bounded number of times, and past that it
// reports why the turn died. Grow on Demand's checkpoint (resize/checkpoint.ts) is the same idea for a stop that was planned.

/** The state directory's file for the turn that is running, next to resize.json. */
export const turnPath = (stateDir: string) => join(stateDir, "turn.json");
/** Every death this box saw, one JSON line each: the record the next worker (or person) on this disk can read. */
export const deathsPath = (stateDir: string) => join(stateDir, "turn-deaths.jsonl");

/** A dead turn is restarted this many times; the next death is reported instead. */
export const MAX_RECOVERIES = 2;
/** The agent wrote nothing for this long with no tool running: it is taken for hung. */
export const STALL_QUIET_MS = 30 * 60_000;
/** The same with a tool running: longer than the longest command a turn may wait on (two hours). */
export const STALL_TOOL_MS = 3 * 60 * 60_000;

export interface OpenTurn {
  v: 1;
  /** When the turn started. */
  at: number;
  /** The machine and the kernel's OOM-kill count when it started: a different boot ID is a restarted box, a higher count an OOM kill. */
  bootId: string | null;
  oomKills: number | null;
  sessionId?: string;
  /** The user message it runs for, when the bridge knows it. */
  text?: string;
  /** The last shell command it started. */
  step?: string;
  /** How many times it has been restarted after dying. */
  attempts: number;
  /** Why it last died, for the continuation after a grow moved the box. */
  death?: TurnDeath;
}

/** What the journal reads from the machine; tests replace them. */
export interface Probes {
  bootId(): string | null;
  /** OOM kills since boot (/proc/vmstat), or null where there is no such count (a Mac). */
  oomKills(): number | null;
  now(): number;
}

export function oomKills(): number | null {
  try {
    const m = /^oom_kill (\d+)$/m.exec(readFileSync("/proc/vmstat", "utf8"));
    return m ? Number(m[1]) : null;
  } catch {
    return null;
  }
}

export const machineProbes: Probes = { bootId, oomKills, now: () => Date.now() };

/** The turn a process that is gone left open, or null: none, or a file this bridge did not write. */
export function readOpenTurn(path: string): OpenTurn | null {
  try {
    const v = JSON.parse(readFileSync(path, "utf8")) as Partial<OpenTurn> | null;
    if (!v || v.v !== 1 || typeof v.at !== "number" || typeof v.attempts !== "number") return null;
    return {
      v: 1,
      at: v.at,
      bootId: typeof v.bootId === "string" ? v.bootId : null,
      oomKills: typeof v.oomKills === "number" ? v.oomKills : null,
      attempts: Math.max(0, Math.floor(v.attempts)),
      ...(typeof v.sessionId === "string" ? { sessionId: v.sessionId } : {}),
      ...(typeof v.text === "string" ? { text: v.text } : {}),
      ...(typeof v.step === "string" ? { step: v.step } : {}),
      ...(v.death && typeof v.death === "object" ? { death: v.death } : {}),
    };
  } catch {
    return null;
  }
}

/** The running turn, on disk from its first moment to its last. Every write is fsynced: the machine may stop right after. */
export class TurnJournal {
  private turn: OpenTurn | null = null;

  constructor(
    private readonly file: string,
    private readonly probes: Probes = machineProbes,
  ) {}

  /** The turn that is running, or null between turns. */
  get current(): OpenTurn | null {
    return this.turn;
  }

  /** A turn started. One already open is kept (a message steered into it): only what it lacked is filled in. */
  open(o: { text?: string; sessionId?: string; attempts?: number; death?: TurnDeath; step?: string } = {}) {
    const t = this.turn;
    if (t) {
      if ((t.text || !o.text) && (t.sessionId || !o.sessionId)) return;
      this.turn = { ...t, ...(t.text ? {} : o.text ? { text: o.text } : {}), ...(t.sessionId ? {} : o.sessionId ? { sessionId: o.sessionId } : {}) };
    } else {
      this.turn = {
        v: 1,
        at: this.probes.now(),
        bootId: this.probes.bootId(),
        oomKills: this.probes.oomKills(),
        attempts: o.attempts ?? 0,
        ...(o.sessionId ? { sessionId: o.sessionId } : {}),
        ...(o.text ? { text: o.text.slice(0, 4000) } : {}),
        ...(o.step ? { step: o.step } : {}), // a restarted turn: the command it died under, until it starts another
        ...(o.death ? { death: o.death } : {}),
      };
    }
    this.save();
  }

  /** The agent's session, once it has one. */
  session(id: string) {
    if (!this.turn || this.turn.sessionId === id) return;
    this.turn = { ...this.turn, sessionId: id };
    this.save();
  }

  /** A shell command is about to run in the turn. */
  step(command: string) {
    if (!this.turn) return;
    this.turn = { ...this.turn, step: command.slice(0, 2000) };
    this.save();
  }

  /** The turn died and is being restarted: one more attempt, and why. The OOM count starts over so the next death is judged on its own. */
  retry(death: TurnDeath): OpenTurn {
    const t = this.turn ?? { v: 1 as const, at: this.probes.now(), attempts: 0, bootId: null, oomKills: null };
    this.turn = { ...t, bootId: this.probes.bootId(), oomKills: this.probes.oomKills(), attempts: t.attempts + 1, death };
    this.save();
    return this.turn;
  }

  /** Takes over the turn a dead process left (read with readOpenTurn), so its attempts go on counting. */
  adopt(turn: OpenTurn) {
    this.turn = turn;
  }

  /** The turn ended (or was given up): nothing is left to find. */
  close() {
    this.turn = null;
    try {
      rmSync(this.file, { force: true });
    } catch {
      /* a file that stays is judged again at the next start, by a Worker that says whether a turn is expected */
    }
  }

  private save() {
    try {
      mkdirSync(join(this.file, ".."), { recursive: true, mode: 0o700 });
      const fd = openSync(this.file, "w", 0o600); // it holds the user's message
      try {
        writeSync(fd, JSON.stringify(this.turn));
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
    } catch {
      /* without the file a death is still seen by the process that survives it; only a restart of the bridge would miss it */
    }
  }
}

/** How the bridge found out: the agent's process ended, it stopped writing, or this bridge started and found the turn open. */
export type Finding = { how: "exit"; code: number | null; signal: string | null } | { how: "stalled" } | { how: "restart" };

/**
 * Why the turn died, from what the machine says now against what the journal recorded when the turn started. An OOM kill is only
 * blamed when the kernel counted one during the turn and the process did not end by itself.
 */
export function diagnose(turn: OpenTurn, found: Finding, probes: Pick<Probes, "bootId" | "oomKills">): TurnDeath {
  const { sameBoot, killed } = sinceStart(turn, probes);
  const step = turn.step?.replace(/\s+/g, " ").slice(0, 200);
  const kind = turn.step ? heavyStep(turn.step)?.kind : undefined;
  const base = { attempts: turn.attempts, ...(step ? { step } : {}), ...(kind ? { kind } : {}), ...(killed ? { oomKills: killed } : {}) };
  if (found.how === "stalled") return { cause: "stalled", ...base };
  if (found.how === "restart") return { cause: !sameBoot ? "machine_restarted" : killed ? "out_of_memory" : "bridge_restarted", ...base };
  const signal = found.signal ?? (found.code === 137 ? "SIGKILL" : null);
  if (killed && signal === "SIGKILL") return { cause: "out_of_memory", signal, ...base };
  if (signal) return { cause: "agent_killed", signal, ...base };
  return { cause: "agent_exited", ...(found.code !== null ? { code: found.code } : {}), ...base };
}

/** Whether the machine was not restarted since the turn started, and how many OOM kills the kernel counted since (its count starts over at a boot). */
function sinceStart(turn: OpenTurn, probes: Pick<Probes, "bootId" | "oomKills">) {
  const now = probes.oomKills();
  const boot = probes.bootId();
  const sameBoot = !turn.bootId || !boot || turn.bootId === boot;
  const killed = sameBoot && turn.oomKills !== null && now !== null && now > turn.oomKills ? now - turn.oomKills : 0;
  return { sameBoot, killed };
}

/** What to do about a dead turn: restart it, move to a bigger machine first when memory killed it, or give up and say why. */
export function nextStep(death: TurnDeath, o: { max?: number; canGrow: boolean }): "retry" | "grow" | "give_up" {
  if (death.attempts >= (o.max ?? MAX_RECOVERIES)) return "give_up";
  return death.cause === "out_of_memory" && o.canGrow ? "grow" : "retry";
}

/** Whether a running turn is hung: nothing from the agent for too long, judged more patiently while a tool runs. */
export const stalled = (o: { now: number; lastOutputAt: number; toolsRunning: number; quietMs?: number; toolMs?: number }) =>
  o.now - o.lastOutputAt > (o.toolsRunning > 0 ? (o.toolMs ?? STALL_TOOL_MS) : (o.quietMs ?? STALL_QUIET_MS));

/** The most of the user's message the continuation repeats. */
const MAX_TEXT = 2000;

/**
 * What the restarted agent is told. Like the continuation after a resize (resize/checkpoint.ts) it reads as a note from the system:
 * what happened, what is gone, and to carry on. `includeText`: the session could not be resumed, so the request is repeated.
 * `grewToGB`: the box was moved to a bigger machine first.
 */
export function recoveryPrompt(turn: Pick<OpenTurn, "text" | "step">, death: TurnDeath, o: { includeText?: boolean; grewToGB?: number } = {}): string {
  const reason = turnDeathReason(death);
  const what = death.cause === "out_of_memory" ? `This machine ${reason}` : reason.charAt(0).toUpperCase() + reason.slice(1);
  const paragraphs = [
    `${what} in the middle of your turn, and you were restarted${o.grewToGB ? ` on a machine with ${o.grewToGB} GB of memory` : ""}. Running processes, background jobs and dev servers are gone; files on disk are kept.`,
  ];
  if (o.includeText && turn.text) paragraphs.push(`The request you were working on:\n\n${turn.text.slice(0, MAX_TEXT)}`);
  const command = turn.step;
  const again = death.cause === "out_of_memory" && !o.grewToGB ? "run it again by itself, with nothing heavy beside it" : "check its result and run it again if needed";
  if (!command) paragraphs.push(`A command may have been cut off: ${again}. Then carry on with what you were doing.`);
  else if (/[\n`]/.test(command) || command.length > 300) paragraphs.push(`The command below was cut off: ${again}.`, `\`\`\`\n${command}\n\`\`\``, "Then carry on with what you were doing.");
  else paragraphs.push(`The command \`${command}\` was cut off: ${again}. Then carry on with what you were doing.`);
  return paragraphs.length === 2 ? paragraphs.join(" ") : paragraphs.join("\n\n");
}

/** Appends a death to the box's own record. Best effort. */
export function recordDeath(stateDir: string, entry: { at: number; death: TurnDeath; action: string; bootId: string | null; sessionId?: string; stderrTail?: string }) {
  try {
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    appendFileSync(deathsPath(stateDir), `${JSON.stringify(entry)}\n`, { mode: 0o600 });
  } catch {
    /* the frame the Worker gets says the same */
  }
}

import { z } from "zod";
import { MACHINE_TYPES, machineType, type MachineType } from "./builds.ts";

// Grow on demand (docs/resize.md): a worker's box starts on its build's size, moves to a bigger one when it runs short of memory and
// goes back when it sleeps. Boat has no live resize: the box is stopped and resumed on the other size, which is a new machine. Only
// the disk survives, so the bridge saves the agent's turn before the stop and carries on with it after.

/** Memory of each Boat machine size, in GB (https://docs.boat.dev/machines). */
export const MACHINE_MEMORY_GB: Record<MachineType, number> = { small: 4, default: 8, large: 16, xlarge: 32 };

/** One size up: where a build's "Grow on Demand" stops unless its owner picks another size. The largest size has none above it. */
export const oneSizeUp = (size: MachineType): MachineType => MACHINE_TYPES[Math.min(MACHINE_TYPES.indexOf(size) + 1, MACHINE_TYPES.length - 1)]!;

/** A resize under way, on the worker (`Dork.resizing`): the chat shows it as one quiet line, never as an error. */
export const resizing = z.object({ direction: z.enum(["grow", "shrink"]), from: machineType, to: machineType, since: z.number() });
export type Resizing = z.infer<typeof resizing>;

/** The chat's line while a box changes size. */
export const resizeLine = (r: Pick<Resizing, "direction" | "to">) => `${r.direction === "grow" ? "Growing" : "Shrinking"} this machine to ${MACHINE_MEMORY_GB[r.to]} GB…`;

/** The step a resize cuts short, when the bridge knows it: the command the agent was about to run. It is run again on the new machine. */
export const resizeStep = z.object({ tool: z.string().max(60), command: z.string().max(4000) });
export type ResizeStep = z.infer<typeof resizeStep>;

/**
 * What the bridge asks the Worker (the `resize` rpc). `reason`: what the in-box watcher saw (`low_memory`, `memory_pressure`,
 * `oom_kill`) or `heavy_step` before a command known to need memory, with `minMemoryGB` and the `step` to run again.
 */
export const resizeRequest = z.object({
  direction: z.enum(["grow", "shrink"]),
  reason: z.string().min(1).max(60),
  detail: z.string().max(300).optional(),
  urgent: z.boolean().optional(),
  minMemoryGB: z.number().positive().max(64).optional(),
  step: resizeStep.optional(),
});
export type ResizeRequest = z.infer<typeof resizeRequest>;

/** The Worker's answer. `resizing`: a `checkpoint` command follows and the box stops. `refused`: nothing happens; ask again after `retryAfterSec`. */
export const resizeReply = z.object({
  action: z.enum(["resizing", "refused"]),
  to: machineType.optional(),
  reason: z.string().max(60).optional(),
  message: z.string().max(300).optional(),
  retryAfterSec: z.number().optional(),
});
export type ResizeReply = z.infer<typeof resizeReply>;

/**
 * In the bridge's configure: whether this box may grow, and between which sizes. Absent (an older server, a Mac): never.
 * `carryOn`: the box was just resized under a running turn. A bridge that starts and finds no checkpoint of its own (the old one was
 * out of memory, or too old to write one) carries the turn on from this instead of reporting the agent idle.
 */
export const resizeConfig = z.object({
  enabled: z.boolean(),
  size: machineType,
  min: machineType,
  max: machineType,
  carryOn: z.object({ direction: z.enum(["grow", "shrink"]), to: machineType }).optional(),
});
export type ResizeConfig = z.infer<typeof resizeConfig>;

/**
 * Commands to the bridge around a resize. `checkpoint`: the box is about to stop; save the turn, stop the agent cleanly, hold new
 * messages and answer `checkpointed`. `restore`: the resize is over on the machine the bridge is still running on (Boat handed the
 * same machine back, or the resize was called off): carry on with the saved turn. A bridge that starts on a new machine finds what
 * the checkpoint saved on its disk and needs no `restore`.
 */
export const checkpointFrame = z.object({ t: z.literal("checkpoint"), direction: z.enum(["grow", "shrink"]), to: machineType });
export const restoreFrame = z.object({ t: z.literal("restore"), resized: z.boolean(), size: machineType });
/** The bridge's answer to `checkpoint` (`cid`: that command's). `turn`: a turn was running and will be carried on. */
export const checkpointedFrame = z.object({ t: z.literal("checkpointed"), cid: z.string().optional(), turn: z.boolean() });

import type { BuildView, MachineType, RunView } from "@dorks/shared";
import { MACHINE_MEMORY_GB, MACHINE_TYPES, oneSizeUp, RUN_STEPS } from "@dorks/shared";
import type { StatusTone } from "@/components/PagePrimitives";
import { ago } from "@/lib/format";

export const MACHINE_SIZES: readonly { value: MachineType; label: string; short: string; specs: string; price: string }[] = [
  { value: "small", label: "Small", short: "Small · 2 CPU", specs: "2 CPU, 4 GB", price: "$0.018/h" },
  { value: "default", label: "Default", short: "Default · 4 CPU", specs: "4 CPU, 8 GB", price: "$0.036/h" },
  { value: "large", label: "Large", short: "Large · 8 CPU", specs: "8 CPU, 16 GB", price: "$0.072/h" },
  { value: "xlarge", label: "Extra large", short: "Extra large · 16 CPU", specs: "16 CPU, 32 GB", price: "$0.20/h" },
];

export const sizeInfoOf = (m: MachineType) => MACHINE_SIZES.find((s) => s.value === m) ?? MACHINE_SIZES[1]!;

export const growSizeChoices = (size: MachineType): { value: MachineType; label: string }[] =>
  MACHINE_SIZES.filter((s) => MACHINE_TYPES.indexOf(s.value) > MACHINE_TYPES.indexOf(size)).map((s) => ({
    value: s.value,
    label: `${s.label} · ${MACHINE_MEMORY_GB[s.value]} GB`,
  }));

export const largestSizeOf = (build: Pick<BuildView, "machineType" | "maxMachineType">): MachineType => {
  const pick = build.maxMachineType;
  return pick && MACHINE_TYPES.indexOf(pick) > MACHINE_TYPES.indexOf(build.machineType) ? pick : oneSizeUp(build.machineType);
};

export const STEP_LABELS: Record<string, string> = {
  prepare: "Cleaning up",
  create: "Creating machine",
  start: "Starting machine",
  clone: "Cloning repos",
  setup: "Running setup",
  scan: "Checking secrets",
  save: "Saving image",
  finish: "Finishing up",
};

export function stepIndexOf(step: string | null | undefined): number {
  if (!step) return 0;
  const idx = (RUN_STEPS as readonly string[]).indexOf(step);
  return idx >= 0 ? idx + 1 : 0;
}

export function formatDuration(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  return sec < 60 ? `${sec}s` : `${Math.floor(sec / 60)}m ${sec % 60}s`;
}

export const missingBuildVars = (b: BuildView): string[] => b.vars.filter((v) => v.buildTime && v.requested).map((v) => v.name);

export const canStartBuild = (b: BuildView, missing: string[]): boolean => !b.activeRun && missing.length === 0 && (b.approved || !!b.image);

export function buildStatusInfo(b: BuildView): { text: string; tone: StatusTone } {
  if (b.activeRun) {
    return {
      text:
        b.activeRun.status === "queued"
          ? "Waiting to build"
          : `${b.activeRun.kind === "trial" ? "Trying" : b.activeRun.startedBy === "auto" ? "Rebuilding" : "Building"} · ${STEP_LABELS[b.activeRun.step ?? ""] ?? "Starting"}`,
      tone: "running",
    };
  }
  if (!b.image && !b.approved) return { text: "Waiting for approval", tone: "warning" };
  if (!b.image) {
    return b.lastRun?.kind === "image" && b.lastRun.status === "failed" ? { text: "Build failed", tone: "danger" } : { text: "Not built yet", tone: "idle" };
  }
  if (b.image.stale) {
    return b.autoRebuild?.state === "waiting" ? { text: "Updating soon", tone: "idle" } : { text: "Out of date", tone: "warning" };
  }
  return { text: `Built ${ago(b.image.at) ?? "recently"}`, tone: "success" };
}

export function runStatusLabel(r: RunView): string {
  if (r.status === "running") return STEP_LABELS[r.step ?? ""] ?? "Running";
  if (r.status === "queued") return "Waiting";
  if (r.status === "succeeded") return "Succeeded";
  if (r.status === "cancelled") return "Cancelled";
  return "Failed";
}

export function runStatusTone(r: RunView): StatusTone {
  if (r.status === "running" || r.status === "queued") return "running";
  if (r.status === "succeeded") return "success";
  if (r.status === "failed") return "danger";
  return "idle";
}

export function runDurationLabel(r: RunView): string {
  if (!r.startedAt) return "";
  return formatDuration((r.finishedAt ?? Date.now()) - r.startedAt);
}

export function runStarterLabel(r: RunView): string {
  if (r.startedBy === "owner") return "by you";
  if (r.startedBy === "auto") return "automatically";
  return "by an agent";
}

export function firstLineOf(text: string): string {
  return text.trim().split("\n")[0] ?? "";
}

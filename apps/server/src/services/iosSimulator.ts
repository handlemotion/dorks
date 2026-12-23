import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fail } from "../app";

const execFileAsync = promisify(execFile);

const EXEC_TIMEOUT_MS = 15_000;
const BOOT_TIMEOUT_MS = 30_000;
const SCREENSHOT_MAX_BYTES = 15 * 1024 * 1024;
const UDID_RE = /^[0-9A-Fa-f-]{8,64}$/;

export interface SimulatorDevice {
  udid: string;
  name: string;
  state: "Booted" | "Shutdown" | "Booting" | "Shutting Down" | string;
  runtime: string;
  deviceTypeIdentifier: string;
  lastUsedAt?: string;
}

export interface SimulatorStatus {
  available: boolean;
  reason?: string;
  devices: SimulatorDevice[];
  activeDevice: SimulatorDevice | null;
}

export type SimulatorAction =
  | { action: "tap"; udid?: string; x: number; y: number }
  | { action: "swipe"; udid?: string; x: number; y: number; toX: number; toY: number; durationMs?: number }
  | { action: "button"; udid?: string; button: "home" | "lock" | "shake" | "rotateLeft" | "rotateRight" }
  | { action: "appearance"; udid?: string; mode: "light" | "dark" }
  | { action: "openUrl"; udid?: string; url: string }
  | { action: "launch"; udid?: string; bundleId: string }
  | { action: "text"; udid?: string; text: string };

interface RawSimctlDevice {
  udid?: string;
  name?: string;
  state?: string;
  isAvailable?: boolean;
  deviceTypeIdentifier?: string;
  lastUsedAt?: string;
}

interface RawSimctlList {
  devices?: Record<string, RawSimctlDevice[]>;
}

/** Parses `com.apple.CoreSimulator.SimRuntime.iOS-27-0` into `iOS 27.0`. */
export function formatRuntime(runtimeId: string): string {
  const m = /SimRuntime\.([A-Za-z]+)-(\d+)(?:-(\d+))?(?:-(\d+))?/.exec(runtimeId);
  if (!m) return runtimeId;
  const parts = [m[2], m[3], m[4]].filter(Boolean).join(".");
  return `${m[1]} ${parts}`;
}

/** Parses `xcrun simctl list devices available --json` output into sorted iPhone devices. */
export function parseSimctlDevices(rawJson: string): SimulatorDevice[] {
  const parsed = JSON.parse(rawJson) as RawSimctlList;
  const devices: SimulatorDevice[] = [];
  for (const [runtimeId, list] of Object.entries(parsed.devices ?? {})) {
    if (!runtimeId.includes("iOS")) continue;
    const runtime = formatRuntime(runtimeId);
    for (const d of list) {
      if (!d.isAvailable || !d.udid || !d.name) continue;
      if (d.deviceTypeIdentifier && !d.deviceTypeIdentifier.includes("iPhone")) continue;
      devices.push({
        udid: d.udid,
        name: d.name,
        state: d.state ?? "Shutdown",
        runtime,
        deviceTypeIdentifier: d.deviceTypeIdentifier ?? "",
        ...(d.lastUsedAt ? { lastUsedAt: d.lastUsedAt } : {}),
      });
    }
  }
  devices.sort((a, b) => {
    const aBooted = a.state === "Booted" ? 1 : 0;
    const bBooted = b.state === "Booted" ? 1 : 0;
    if (aBooted !== bBooted) return bBooted - aBooted;
    if (a.lastUsedAt && b.lastUsedAt && a.lastUsedAt !== b.lastUsedAt) return b.lastUsedAt.localeCompare(a.lastUsedAt);
    if (a.lastUsedAt && !b.lastUsedAt) return -1;
    if (!a.lastUsedAt && b.lastUsedAt) return 1;
    return a.name.localeCompare(b.name);
  });
  return devices;
}

function assertMac(): void {
  if (process.platform !== "darwin") {
    fail("not_configured", "iOS Simulator preview is only available on macOS with Xcode.");
  }
}

function validateUdid(udid: string | undefined): string | undefined {
  if (!udid) return undefined;
  if (!UDID_RE.test(udid)) fail("invalid", "Invalid simulator UDID.");
  return udid;
}

async function runSimctl(args: string[], timeoutMs = EXEC_TIMEOUT_MS): Promise<string> {
  try {
    const { stdout } = await execFileAsync("xcrun", ["simctl", ...args], {
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
    });
    return stdout;
  } catch (e) {
    const err = e as { stderr?: string; message?: string };
    const detail = (err.stderr || err.message || "xcrun simctl failed").trim();
    fail("failed", detail.slice(0, 300));
  }
}

export async function listSimulators(): Promise<SimulatorDevice[]> {
  assertMac();
  const stdout = await runSimctl(["list", "devices", "available", "--json"]);
  return parseSimctlDevices(stdout);
}

export async function simulatorStatus(): Promise<SimulatorStatus> {
  if (process.platform !== "darwin") {
    return { available: false, reason: "iOS Simulator requires macOS with Xcode.", devices: [], activeDevice: null };
  }
  try {
    const devices = await listSimulators();
    const activeDevice = devices.find((d) => d.state === "Booted") ?? null;
    return { available: true, devices, activeDevice };
  } catch (e) {
    const reason = e instanceof Error ? e.message : "Xcode Simulator is not available.";
    return { available: false, reason, devices: [], activeDevice: null };
  }
}

export async function bootSimulator(requestedUdid?: string): Promise<SimulatorStatus> {
  assertMac();
  const udid = validateUdid(requestedUdid);
  const devices = await listSimulators();
  const target = udid ? devices.find((d) => d.udid === udid) : (devices.find((d) => d.state === "Booted") ?? devices[0]);
  if (!target) fail("not_found", "No available iPhone simulator found in Xcode.");

  if (target.state !== "Booted") {
    try {
      await execFileAsync("xcrun", ["simctl", "boot", target.udid], { timeout: BOOT_TIMEOUT_MS });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (!msg.includes("Unable to boot device in current state: Booted")) {
        fail("failed", `Could not boot ${target.name}: ${msg.slice(0, 200)}`);
      }
    }
  }
  // Open Simulator.app in the background (-g keeps focus on Dorks) so Xcode's simulator engine renders and accepts input.
  await execFileAsync("open", ["-g", "-a", "Simulator", "--args", "-CurrentDeviceUDID", target.udid], { timeout: 10_000 }).catch(() => {});
  return simulatorStatus();
}

export async function shutdownSimulator(requestedUdid?: string): Promise<SimulatorStatus> {
  assertMac();
  const udid = validateUdid(requestedUdid);
  const target = udid ?? "booted";
  await runSimctl(["shutdown", target]).catch(() => {});
  return simulatorStatus();
}

/** Captures a raw PNG or JPEG frame directly from Xcode's iOS Simulator framebuffer. */
export async function captureSimulatorFrame(requestedUdid?: string, format: "png" | "jpeg" = "png"): Promise<Buffer> {
  assertMac();
  const udid = validateUdid(requestedUdid) ?? "booted";
  try {
    const { stdout } = await execFileAsync("xcrun", ["simctl", "io", udid, "screenshot", `--type=${format}`, "-"], {
      encoding: "buffer",
      timeout: EXEC_TIMEOUT_MS,
      maxBuffer: SCREENSHOT_MAX_BYTES,
    });
    return stdout;
  } catch (e) {
    const err = e as { stderr?: Buffer | string; message?: string };
    const stderr = Buffer.isBuffer(err.stderr) ? err.stderr.toString("utf8") : (err.stderr ?? "");
    const detail = (stderr || err.message || "Could not capture simulator screen").trim();
    if (detail.includes("No devices are booted")) {
      fail("conflict", "No iOS Simulator is booted.");
    }
    fail("failed", detail.slice(0, 300));
  }
}

/**
 * Sends a native interaction to the booted iOS Simulator:
 * - `appearance` and `openUrl` go directly through `xcrun simctl`.
 * - `button`, `tap`, `swipe`, and `text` use Simulator.app via AppleScript/JXA CoreGraphics events.
 */
export async function sendSimulatorAction(input: SimulatorAction): Promise<{ ok: true }> {
  assertMac();
  const udid = validateUdid(input.udid) ?? "booted";

  if (input.action === "appearance") {
    await runSimctl(["ui", udid, "appearance", input.mode]);
    return { ok: true };
  }

  if (input.action === "openUrl") {
    const url = input.url.trim();
    if (!url || !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url)) fail("invalid", "URL must include a scheme (e.g. https:// or myapp://).");
    await runSimctl(["openurl", udid, url]);
    return { ok: true };
  }

  if (input.action === "launch") {
    const bundleId = input.bundleId.trim();
    if (!bundleId || !/^[A-Za-z0-9.-]+$/.test(bundleId)) fail("invalid", "Invalid iOS bundle identifier.");
    await runSimctl(["launch", udid, bundleId]);
    return { ok: true };
  }

  if (input.action === "button") {
    const keyMap: Record<typeof input.button, string> = {
      home: 'keystroke "h" using {command down, shift down}',
      lock: 'keystroke "l" using {command down}',
      shake: 'keystroke "z" using {control down, command down}',
      rotateLeft: "key code 123 using {command down}",
      rotateRight: "key code 124 using {command down}",
    };
    const script = `tell application "Simulator" to activate\ndelay 0.05\ntell application "System Events" to ${keyMap[input.button]}`;
    await execFileAsync("osascript", ["-e", script], { timeout: 5_000 }).catch((e) => {
      fail("failed", `Could not send button to Simulator: ${e instanceof Error ? e.message.slice(0, 200) : "unknown"}`);
    });
    return { ok: true };
  }

  if (input.action === "text") {
    const text = input.text;
    if (!text) return { ok: true };
    const escaped = text.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    const script = `tell application "Simulator" to activate\ndelay 0.05\ntell application "System Events" to keystroke "${escaped}"`;
    await execFileAsync("osascript", ["-e", script], { timeout: 5_000 }).catch((e) => {
      fail("failed", `Could not type into Simulator: ${e instanceof Error ? e.message.slice(0, 200) : "unknown"}`);
    });
    return { ok: true };
  }

  if (input.action === "tap" || input.action === "swipe") {
    const x = Math.max(0, Math.min(1, input.x));
    const y = Math.max(0, Math.min(1, input.y));
    const toX = input.action === "swipe" ? Math.max(0, Math.min(1, input.toX)) : x;
    const toY = input.action === "swipe" ? Math.max(0, Math.min(1, input.toY)) : y;
    const isSwipe = input.action === "swipe";
    // Use JXA + CoreGraphics to click/drag at the normalized (x, y) position inside the frontmost Simulator window.
    const jxa = `
ObjC.import('Cocoa');
ObjC.import('CoreGraphics');
const se = Application('System Events');
const sim = Application('Simulator');
sim.activate();
delay(0.05);
const proc = se.processes.byName('Simulator');
const win = proc.windows[0];
const pos = win.position();
const size = win.size();
// Simulator window has a ~28pt titlebar above the device frame.
const titleBar = 28;
const startX = pos[0] + size[0] * ${x};
const startY = pos[1] + titleBar + (size[1] - titleBar) * ${y};
const endX = pos[0] + size[0] * ${toX};
const endY = pos[1] + titleBar + (size[1] - titleBar) * ${toY};
const p1 = $.CGPointMake(startX, startY);
const down = $.CGEventCreateMouseEvent(null, $.kCGEventLeftMouseDown, p1, $.kCGMouseButtonLeft);
$.CGEventPost($.kCGHIDEventTap, down);
${
  isSwipe
    ? `
const steps = 10;
for (let i = 1; i <= steps; i++) {
  delay(0.015);
  const px = startX + (endX - startX) * (i / steps);
  const py = startY + (endY - startY) * (i / steps);
  const drag = $.CGEventCreateMouseEvent(null, $.kCGEventLeftMouseDragged, $.CGPointMake(px, py), $.kCGMouseButtonLeft);
  $.CGEventPost($.kCGHIDEventTap, drag);
}
`
    : "delay(0.04);"
}
const p2 = $.CGPointMake(endX, endY);
const up = $.CGEventCreateMouseEvent(null, $.kCGEventLeftMouseUp, p2, $.kCGMouseButtonLeft);
$.CGEventPost($.kCGHIDEventTap, up);
`;
    await execFileAsync("osascript", ["-l", "JavaScript", "-e", jxa], { timeout: 8_000 }).catch((e) => {
      fail("failed", `Could not send touch to Simulator: ${e instanceof Error ? e.message.slice(0, 200) : "unknown"}`);
    });
    return { ok: true };
  }

  fail("invalid", "Unknown simulator action.");
}

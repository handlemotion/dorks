// Persistent headless Chrome over the DevTools Protocol (CDP), using Node's built-in WebSocket (no dependencies).
// Keeps one headless Chrome warm across screenshot_share calls so each shot takes ~200-500ms instead of spawning
// a fresh Chrome with an 8s virtual-time budget. Every shot runs in its own disposable browser context.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const FLAGS = [
  "--headless=new",
  "--disable-gpu",
  "--disable-dev-shm-usage",
  "--disable-extensions",
  "--disable-background-networking",
  "--disable-component-update",
  "--disable-sync",
  "--disable-default-apps",
  "--disable-breakpad",
  "--disable-features=Translate,OptimizationHints,MediaRouter,BackForwardCache",
  "--no-first-run",
  "--no-default-browser-check",
  "--mute-audio",
  "--hide-scrollbars",
  "--force-color-profile=srgb",
  "--font-render-hinting=none",
];

const IDLE_MS = 5 * 60_000;
const BOOT_TIMEOUT_MS = 15_000;
const NAV_TIMEOUT_MS = 15_000;

export interface CdpShotOptions {
  url: string;
  width: number;
  height: number;
  scale: number;
  dark: boolean;
  /** Optional CSS selector to wait for before taking the screenshot. */
  waitFor?: string;
  /** Optional CSS selector to crop the screenshot to. */
  selector?: string;
  /** Optional wait timeout in ms (default 10000). */
  timeoutMs?: number;
}

interface PendingCall {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  method: string;
}

class WarmChrome {
  private proc: ChildProcess | null = null;
  private profile: string | null = null;
  private ws: WebSocket | null = null;
  private nextId = 0;
  private pending = new Map<number, PendingCall>();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private booting: Promise<void> | null = null;
  private chromePath: string | null = null;

  constructor() {
    const cleanup = () => this.close();
    process.once("exit", cleanup);
  }

  private alive(): boolean {
    return !!this.proc && this.proc.exitCode === null && !!this.ws && this.ws.readyState === WebSocket.OPEN;
  }

  private touch() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.close(), IDLE_MS);
    this.idleTimer.unref();
  }

  close() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    for (const p of this.pending.values()) p.reject(new Error("Chrome closed"));
    this.pending.clear();
    try {
      this.ws?.close();
    } catch {
      /* ignore */
    }
    this.ws = null;
    if (this.proc && this.proc.exitCode === null) {
      try {
        this.proc.kill("SIGKILL");
      } catch {
        /* ignore */
      }
    }
    this.proc = null;
    if (this.profile) {
      try {
        rmSync(this.profile, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
      this.profile = null;
    }
  }

  private async ensure(chrome: string): Promise<void> {
    if (this.alive() && this.chromePath === chrome) {
      this.touch();
      return;
    }
    if (this.booting) return this.booting;
    this.booting = this.boot(chrome).finally(() => {
      this.booting = null;
    });
    return this.booting;
  }

  private async boot(chrome: string): Promise<void> {
    this.close();
    const profile = mkdtempSync(join(tmpdir(), "dorks-cdp-"));
    const args = [
      ...FLAGS,
      ...(process.getuid?.() === 0 ? ["--no-sandbox"] : []),
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "about:blank",
    ];
    const proc = spawn(chrome, args, { stdio: "ignore" });
    this.proc = proc;
    this.profile = profile;
    this.chromePath = chrome;

    proc.once("exit", () => {
      if (this.proc === proc) this.close();
    });

    const portFile = join(profile, "DevToolsActivePort");
    const [port, path] = await until(
      "Chrome DevTools port",
      () => {
        if (proc.exitCode !== null) throw new Error(`Chrome exited with ${proc.exitCode}`);
        if (!existsSync(portFile)) return null;
        const lines = readFileSync(portFile, "utf8").trim().split("\n");
        return lines.length >= 2 && lines[0] && lines[1] ? ([lines[0], lines[1]] as const) : null;
      },
      BOOT_TIMEOUT_MS,
      30,
    );

    const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Timed out connecting to Chrome DevTools")), 5_000);
      ws.onopen = () => {
        clearTimeout(timer);
        resolve();
      };
      ws.onerror = () => {
        clearTimeout(timer);
        reject(new Error("Could not connect to Chrome DevTools"));
      };
    });

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(String(event.data)) as { id?: number; result?: unknown; error?: { message?: string } };
        if (msg.id !== undefined) {
          const p = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (!p) return;
          if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message ?? "CDP error"}`));
          else p.resolve(msg.result);
        }
      } catch {
        /* ignore malformed messages */
      }
    };
    ws.onclose = () => {
      if (this.ws === ws) this.close();
    };

    this.ws = ws;
    this.touch();
  }

  private send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<T> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error("Chrome WebSocket is not open"));
    const id = ++this.nextId;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, method });
      this.ws!.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  async capture(chrome: string, opts: CdpShotOptions): Promise<Buffer> {
    await this.ensure(chrome);
    const { browserContextId } = await this.send<{ browserContextId: string }>("Target.createBrowserContext", { disposeOnDetach: true });
    let targetId: string | undefined;
    try {
      const created = await this.send<{ targetId: string }>("Target.createTarget", { url: "about:blank", browserContextId });
      targetId = created.targetId;
      const { sessionId } = await this.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
      const s = <T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}) => this.send<T>(method, params, sessionId);

      const mobile = opts.width <= 500;
      await Promise.all([
        s("Page.enable"),
        s("Runtime.enable"),
        s("Emulation.setDeviceMetricsOverride", {
          width: opts.width,
          height: opts.height,
          deviceScaleFactor: opts.scale,
          mobile,
        }),
        s("Emulation.setEmulatedMedia", {
          features: [
            { name: "prefers-color-scheme", value: opts.dark ? "dark" : "light" },
            { name: "prefers-reduced-motion", value: "reduce" },
          ],
        }),
      ]);

      const evalInPage = async <T>(expression: string): Promise<T> => {
        const r = await s<{ result?: { value?: T }; exceptionDetails?: { text?: string; exception?: { description?: string } } }>("Runtime.evaluate", {
          expression,
          awaitPromise: true,
          returnByValue: true,
        });
        if (r.exceptionDetails) {
          throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? "Page evaluation failed");
        }
        return r.result?.value as T;
      };

      const timeoutMs = opts.timeoutMs ?? NAV_TIMEOUT_MS;
      await s("Page.navigate", { url: opts.url });
      await until("page load", () => evalInPage<boolean>("document.readyState === 'complete'"), timeoutMs, 30);

      // Wait for fonts + optional selector + two animation frames so layout/paint settles cleanly.
      await evalInPage("document.fonts ? document.fonts.ready.then(() => true) : true").catch(() => {});
      if (opts.waitFor) {
        const sel = JSON.stringify(opts.waitFor);
        await until(
          `selector ${opts.waitFor}`,
          () => evalInPage<boolean>(`Boolean(document.querySelector(${sel}))`),
          timeoutMs,
          40,
        );
      }
      await evalInPage("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))");

      let clip: { x: number; y: number; width: number; height: number; scale: number } | undefined;
      if (opts.selector) {
        const sel = JSON.stringify(opts.selector);
        const rect = await evalInPage<{ x: number; y: number; width: number; height: number } | null>(
          `(() => { const el = document.querySelector(${sel}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.max(0, r.left), y: Math.max(0, r.top), width: r.width, height: r.height }; })()`,
        );
        if (!rect || rect.width <= 0 || rect.height <= 0) {
          throw new Error(`Selector "${opts.selector}" not found or has zero size.`);
        }
        clip = { ...rect, scale: 1 };
      }

      const { data } = await s<{ data: string }>("Page.captureScreenshot", {
        format: "png",
        ...(clip ? { clip } : {}),
      });
      this.touch();
      return Buffer.from(data, "base64");
    } finally {
      if (targetId) await this.send("Target.closeTarget", { targetId }).catch(() => {});
      await this.send("Target.disposeBrowserContext", { browserContextId }).catch(() => {});
    }
  }
}

async function until<T>(what: string, check: () => T | Promise<T>, ms: number, every: number): Promise<NonNullable<T>> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await check();
    if (v) return v as NonNullable<T>;
    if (Date.now() >= deadline) throw new Error(`Timed out after ${ms} ms waiting for ${what}`);
    await new Promise((r) => setTimeout(r, every));
  }
}

const singleton = new WarmChrome();

/** Render a URL to a PNG buffer using a persistent warm headless Chrome over CDP. */
export function captureWithCdp(chrome: string, opts: CdpShotOptions): Promise<Buffer> {
  return singleton.capture(chrome, opts);
}

/** Shut down the persistent Chrome instance (for tests or clean exit). */
export function closeWarmChrome(): void {
  singleton.close();
}

// Persistent headless Chrome over the DevTools Protocol (CDP), using Node's built-in WebSocket (no dependencies).
// Keeps one headless Chrome warm across screenshot_share calls so each shot takes ~200-500ms instead of spawning
// a fresh Chrome with an 8s virtual-time budget. Every shot runs in its own disposable browser context. A shot can first use the page
// (steps: click, type, press…), waits until it stops loading and changing, and reports what is wrong with the page beside the picture.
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
const NAV_TIMEOUT_MS = 20_000;
const STEP_TIMEOUT_MS = 5_000;
/** Settled: no request open and no DOM change for this long. A page that never goes quiet (a clock, a stream) is taken after SETTLE_MAX_MS. */
const QUIET_MS = 150;
const SETTLE_MAX_MS = 2_000;
/** A request open longer than this is one that stays open (long polling), not the page loading. */
const REQUEST_MAX_MS = 5_000;
const MAX_PROBLEMS = 5;

/** One thing to do on the page before the picture. A target is a CSS selector, or the text or label the user sees. */
export type ShotStep = {
  click?: string;
  hover?: string;
  /** Types into the focused element, or into `into` after clicking it. */
  type?: string;
  into?: string;
  /** A key, with modifiers: "Enter", "Control+K". */
  press?: string;
  waitFor?: string;
  /** A target to bring into view. */
  scrollTo?: string;
};

export interface CdpShot {
  png: Buffer;
  /** What is wrong with the page: uncaught errors, a dev server's error overlay, an error status. */
  problems: string[];
}

/** The page's fault, or the caller's (a target that is not there), so another browser would not do better. */
export class PageError extends Error {}

export interface CdpShotOptions {
  url: string;
  width: number;
  height: number;
  scale: number;
  dark: boolean;
  /** What to wait for before taking the screenshot (a target, as in the steps). */
  waitFor?: string;
  steps?: ShotStep[];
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

type CdpEvent = { method?: string; params?: Record<string, unknown>; sessionId?: string };

class WarmChrome {
  /** Who hears each page's events, by its session. */
  private listeners = new Map<string, (e: CdpEvent) => void>();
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
    this.listeners.clear();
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

  /** Boots Chrome when it is not up, so the shot that follows does not wait for it. */
  async ensure(chrome: string): Promise<void> {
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
    const args = [...FLAGS, ...(process.getuid?.() === 0 ? ["--no-sandbox"] : []), "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"];
    const proc = spawn(chrome, args, { stdio: "ignore" });
    this.proc = proc;
    this.profile = profile;
    this.chromePath = chrome;

    proc.once("exit", () => {
      if (this.proc === proc) this.close();
    });

    const portFile = join(profile, "DevToolsActivePort");
    const [port, path] = await bootStep(
      until(
        "Chrome DevTools port",
        () => {
          if (proc.exitCode !== null) throw new Error(`Chrome exited with ${proc.exitCode}`);
          if (!existsSync(portFile)) return null;
          const lines = readFileSync(portFile, "utf8").trim().split("\n");
          return lines.length >= 2 && lines[0] && lines[1] ? ([lines[0], lines[1]] as const) : null;
        },
        BOOT_TIMEOUT_MS,
        30,
      ),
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
        const msg = JSON.parse(String(event.data)) as CdpEvent & { id?: number; result?: unknown; error?: { message?: string } };
        if (msg.id !== undefined) {
          const p = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (!p) return;
          if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message ?? "CDP error"}`));
          else p.resolve(msg.result);
        } else if (msg.sessionId) this.listeners.get(msg.sessionId)?.(msg);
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

  async capture(chrome: string, opts: CdpShotOptions): Promise<CdpShot> {
    await this.ensure(chrome);
    const { browserContextId } = await this.send<{ browserContextId: string }>("Target.createBrowserContext", { disposeOnDetach: true });
    let session: string | undefined;
    try {
      const { targetId } = await this.send<{ targetId: string }>("Target.createTarget", { url: "about:blank", browserContextId });
      const { sessionId } = await this.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
      session = sessionId;
      const page = new ShotPage((method, params) => this.send(method, params, sessionId));
      this.listeners.set(sessionId, (e) => page.event(e));
      const shot = await page.shoot(opts);
      this.touch();
      return shot;
    } finally {
      if (session) this.listeners.delete(session);
      await this.send("Target.disposeBrowserContext", { browserContextId }).catch(() => {});
    }
  }
}

/** One page being photographed. */
class ShotPage {
  private problems: string[] = [];
  /** Requests under way, and since when. Streams (EventSource, WebSocket) are not counted: they never end. */
  private open = new Map<string, number>();

  constructor(private send: <T = Record<string, unknown>>(method: string, params?: Record<string, unknown>) => Promise<T>) {}

  event({ method, params = {} }: CdpEvent) {
    const id = String(params.requestId ?? "");
    if (method === "Network.requestWillBeSent" && params.type !== "EventSource" && params.type !== "WebSocket") this.open.set(id, Date.now());
    else if (method === "Network.loadingFinished" || method === "Network.loadingFailed") this.open.delete(id);
    else if (method === "Network.responseReceived") this.responded(id, params);
    else if (method === "Runtime.exceptionThrown") this.threw(params);
  }

  private responded(id: string, params: Record<string, unknown>) {
    const r = params.response as { status: number; mimeType: string; url: string };
    if (r.mimeType === "text/event-stream") this.open.delete(id);
    if (params.type === "Document" && r.status >= 400) this.problem(`${r.url} answered ${r.status}`);
  }

  private threw(params: Record<string, unknown>) {
    const d = params.exceptionDetails as { text: string; exception?: { description?: string } };
    this.problem(`Uncaught error: ${(d.exception?.description ?? d.text).split("\n").slice(0, 2).join(" ").slice(0, 300)}`);
  }

  private problem(what: string) {
    if (this.problems.length < MAX_PROBLEMS && !this.problems.includes(what)) this.problems.push(what);
  }

  private async eval<T>(expression: string): Promise<T> {
    const r = await this.send<{ result?: { value?: T }; exceptionDetails?: { text?: string; exception?: { description?: string } } }>("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? "Page evaluation failed");
    return r.result?.value as T;
  }

  /** The same, for a page that may be navigating (a dev server reloads it after bundling a dependency): undefined then. */
  private peek<T>(expression: string): Promise<T | undefined> {
    return this.eval<T>(expression).catch((e: Error) => {
      if (/context|navigat/i.test(e.message)) return undefined;
      throw e;
    });
  }

  private async prepare(o: CdpShotOptions) {
    const mobile = o.width <= 500;
    await Promise.all([
      this.send("Page.enable"),
      this.send("Runtime.enable"),
      this.send("Network.enable"),
      this.send("Page.addScriptToEvaluateOnNewDocument", { source: WATCH_DOM }),
      this.send("Emulation.setFocusEmulationEnabled", { enabled: true }), // shots run side by side, and only one page could have the real focus
      this.send("Emulation.setDeviceMetricsOverride", { width: o.width, height: o.height, deviceScaleFactor: o.scale, mobile }),
      this.send("Emulation.setEmulatedMedia", {
        features: [
          { name: "prefers-color-scheme", value: o.dark ? "dark" : "light" },
          { name: "prefers-reduced-motion", value: "reduce" },
        ],
      }),
    ]);
  }

  async shoot(o: CdpShotOptions): Promise<CdpShot> {
    const timeoutMs = o.timeoutMs ?? NAV_TIMEOUT_MS;
    await this.prepare(o);
    const nav = await this.send<{ errorText?: string }>("Page.navigate", { url: o.url });
    if (nav.errorText) throw new PageError(`it did not load (${nav.errorText})`);
    await until("the page to load", () => this.peek<boolean>("document.readyState === 'complete'"), timeoutMs, 30);
    if (o.waitFor) await this.target(o.waitFor, timeoutMs, "waitFor");
    await this.settle(timeoutMs);
    for (const [i, step] of (o.steps ?? []).entries()) {
      await this.step(step, `step ${i + 1}`);
      await this.settle(timeoutMs);
    }
    if (!(await this.peek<{ drawn: boolean }>(PAGE_STATE))?.drawn) this.problem(`The page is blank after ${timeoutMs / 1000} s`);
    const overlay = await this.peek<string | null>(`document.querySelector("vite-error-overlay")?.shadowRoot?.querySelector(".message")?.textContent ?? null`);
    if (overlay) this.problem(`The dev server shows an error: ${overlay.trim().slice(0, 400)}`);
    const clip = o.selector ? await this.crop(o.selector) : undefined;
    const { data } = await this.send<{ data: string }>("Page.captureScreenshot", { format: "png", ...(clip ? { clip, captureBeyondViewport: true } : {}) });
    return { png: Buffer.from(data, "base64"), problems: this.problems };
  }

  /**
   * Something drawn, fonts in, nothing loading and nothing changing for QUIET_MS, then two frames so the last change is painted. A page
   * still blank or loading (a dev server compiling it for the first time) gets as long as a load does; one that only keeps changing
   * (a clock, a stream) gets SETTLE_MAX_MS from when it had loaded.
   */
  private async settle(timeoutMs: number) {
    const start = Date.now();
    let loadedAt: number | null = null;
    while (Date.now() - start < timeoutMs) {
      const page = await this.peek<{ drawn: boolean; quiet: number }>(PAGE_STATE);
      const now = Date.now();
      const loading = !page?.drawn || [...this.open.values()].some((at) => now - at < REQUEST_MAX_MS);
      if (loading) loadedAt = null;
      else {
        loadedAt ??= now;
        if ((page.quiet >= QUIET_MS && now - start >= QUIET_MS) || now - loadedAt > SETTLE_MAX_MS) break;
      }
      await new Promise((r) => setTimeout(r, 30));
    }
    await this.peek("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))");
  }

  /** Where a target is once it is on screen, brought into view. */
  private async target(target: string, ms: number, what: string): Promise<{ x: number; y: number }> {
    const find = `(${findTarget})(${JSON.stringify(target)})`;
    try {
      return await until(target, () => this.peek<{ x: number; y: number } | null>(find), ms, 40);
    } catch {
      const seen = await this.peek<string[]>(`(${visibleControls})()`);
      throw new PageError(`${what}: nothing on the page matches "${target}" (a CSS selector, or text or a label on screen).${seen?.length ? ` It has: ${seen.join(", ")}.` : ""}`);
    }
  }

  private async step(s: ShotStep, what: string) {
    const at = (target: string) => this.target(target, STEP_TIMEOUT_MS, what);
    if (s.waitFor) await at(s.waitFor);
    if (s.scrollTo) await at(s.scrollTo);
    if (s.hover) await this.mouse("mouseMoved", await at(s.hover));
    if (s.click) await this.click(await at(s.click));
    if (s.type !== undefined) {
      if (s.into) await this.click(await at(s.into));
      await this.send("Input.insertText", { text: s.type });
    }
    if (s.press) await this.press(s.press);
  }

  private mouse(type: string, at: { x: number; y: number }) {
    return this.send("Input.dispatchMouseEvent", { type, ...at, button: type === "mouseMoved" ? "none" : "left", clickCount: type === "mouseMoved" ? 0 : 1 });
  }

  private async click(at: { x: number; y: number }) {
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await this.mouse(type, at);
  }

  private async press(combo: string) {
    const parts = combo.split("+");
    const key = parts.pop() || "+";
    const modifiers = parts.reduce((m, p) => m | (MODIFIERS[p.toLowerCase()] ?? 0), 0);
    const letter = key.length === 1;
    const windowsVirtualKeyCode = KEYS[key] ?? (letter ? key.toUpperCase().charCodeAt(0) : 0);
    const base = { key, code: /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : key, windowsVirtualKeyCode, modifiers };
    const text = key === "Enter" ? "\r" : letter && !(modifiers & ~MODIFIERS.shift!) ? key : undefined;
    await this.send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", ...base, ...(text ? { text } : {}) });
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
  }

  private async crop(selector: string) {
    const rect = await this.eval<{ x: number; y: number; width: number; height: number } | null>(
      `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; el.scrollIntoView({ block: "nearest", behavior: "instant" }); const r = el.getBoundingClientRect(); return { x: Math.max(0, r.left + scrollX), y: Math.max(0, r.top + scrollY), width: r.width, height: r.height }; })()`,
    );
    if (!rect || rect.width <= 0 || rect.height <= 0) throw new PageError(`selector "${selector}" matches nothing, or something with no size`);
    return { ...rect, scale: 1 };
  }
}

const MODIFIERS: Record<string, number> = { alt: 1, option: 1, control: 2, ctrl: 2, meta: 4, cmd: 4, command: 4, shift: 8 };
const KEYS: Record<string, number> = {
  Enter: 13,
  Escape: 27,
  Tab: 9,
  Backspace: 8,
  Delete: 46,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  Home: 36,
  End: 35,
  PageUp: 33,
  PageDown: 34,
};

/** In every document from its start: when its DOM last changed (settle). */
const WATCH_DOM = `window.__dorksChanged = 0; new MutationObserver(() => { window.__dorksChanged = performance.now(); }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });`;

/** Whether anything is on the page yet, and how long its DOM has been still (0 until it and its fonts have loaded). */
const PAGE_STATE = `(() => ({
  drawn: !!document.body && (document.body.innerText.trim() !== "" || !!document.querySelector("img,svg,canvas,video,iframe,input,textarea,vite-error-overlay") || !document.querySelector("script")),
  quiet: document.readyState === "complete" && (!document.fonts || document.fonts.status === "loaded") ? performance.now() - (window.__dorksChanged ?? 0) : 0,
}))()`;

// These two run in the page, as text: the bundler may rename things, so they use nothing from outside themselves.
/** The centre of the first visible match, scrolled into view: by exact text or label, then as a CSS selector, then by part of a text. */
const findTarget = `(target) => {
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden"; };
  const all = (s) => [...document.querySelectorAll(s)];
  const says = (el, test) => test(el.textContent.trim()) && ![...el.children].some((c) => test(c.textContent.trim()));
  const byText = (test) => all("body *:not(script):not(style)").filter((el) => says(el, test));
  const css = () => { try { return all(target); } catch { return []; } };
  const ways = [
    () => all("[aria-label],[placeholder],[title],[alt]").filter((el) => ["aria-label", "placeholder", "title", "alt"].some((a) => el.getAttribute(a) === target)),
    () => byText((t) => t === target),
    css,
    () => byText((t) => t.includes(target)),
  ];
  for (const way of ways) {
    const el = way().find(visible);
    if (!el) continue;
    el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }
  return null;
}`;
/** What a caller could have meant: the names of the controls on screen. */
const visibleControls = `() => [...new Set([...document.querySelectorAll("button,a,input,textarea,select,[role=button],[role=tab],[role=menuitem]")]
  .filter((el) => el.getBoundingClientRect().width > 0)
  .map((el) => (el.getAttribute("aria-label") || el.getAttribute("placeholder") || el.textContent || "").trim().replace(/\\s+/g, " ").slice(0, 40))
  .filter(Boolean))].slice(0, 25)`;

async function until<T>(what: string, check: () => T | Promise<T>, ms: number, every: number): Promise<NonNullable<T>> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = await check();
    if (v) return v as NonNullable<T>;
    if (Date.now() >= deadline) throw new PageError(`timed out after ${ms / 1000} s waiting for ${what}`);
    await new Promise((r) => setTimeout(r, every));
  }
}

/** Chrome not starting is no fault of the page: the caller may try another way. */
const bootStep = <T>(p: Promise<T>): Promise<T> =>
  p.catch((e: Error) => {
    throw new Error(e.message);
  });

const singleton = new WarmChrome();

/** Boots the shared Chrome ahead of a shot, while something else is waited for. Best effort. */
export function warmChrome(chrome: string): void {
  void singleton.ensure(chrome).catch(() => {});
}

/** Render a URL to a PNG buffer using a persistent warm headless Chrome over CDP. */
export function captureWithCdp(chrome: string, opts: CdpShotOptions): Promise<CdpShot> {
  return singleton.capture(chrome, opts);
}

/** Shut down the persistent Chrome instance (for tests or clean exit). */
export function closeWarmChrome(): void {
  singleton.close();
}

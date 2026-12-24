// A small Chrome driver over the DevTools protocol, with no dependencies (Node 24's WebSocket): one headless Chrome, one isolated
// browser context per page, so pages share no storage. Only what scripts/shots needs: viewport and colour scheme, navigation,
// waiting on the page, real mouse and keyboard input, and PNG capture.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CHROMES = [
  process.env.CHROME,
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
];

// Headless with the least running beside the page: no GPU process work, extensions, sync, background fetches or crash uploads.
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

const until = async (what, check, ms = 15000, every = 50) => {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out after ${ms} ms waiting for ${what}`);
    await new Promise((r) => setTimeout(r, every));
  }
};

export async function launchChrome() {
  const bin = CHROMES.find((p) => p && existsSync(p));
  if (!bin) throw new Error("No Chrome found: set CHROME to its path.");
  const profile = mkdtempSync(join(tmpdir(), "shots-chrome-"));
  const proc = spawn(bin, [...FLAGS, "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" });
  // Chrome writes the port it picked to DevToolsActivePort once it listens.
  const portFile = join(profile, "DevToolsActivePort");
  const [port, path] = await until("Chrome to listen", () => existsSync(portFile) && readFileSync(portFile, "utf8").trim().split("\n"), 20000);
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`);
  await new Promise((resolve, reject) => ((ws.onopen = resolve), (ws.onerror = () => reject(new Error("Could not connect to Chrome")))));
  let next = 0;
  const pending = new Map();
  const listeners = new Set();
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id !== undefined) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) p?.reject(new Error(`${p.method}: ${msg.error.message}`));
      else p?.resolve(msg.result);
    } else for (const fn of listeners) fn(msg);
  };
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = ++next;
      pending.set(id, { resolve, reject, method });
      ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });

  return {
    pid: proc.pid,
    /** A fresh page in its own browser context (its own storage), sized and themed. */
    async page({ width, height, scale = 1, mobile = false, dark = false }) {
      const { browserContextId } = await send("Target.createBrowserContext", { disposeOnDetach: true });
      const { targetId } = await send("Target.createTarget", { url: "about:blank", browserContextId });
      const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
      const s = (method, params) => send(method, params, sessionId);
      const errors = [];
      listeners.add((msg) => {
        if (msg.sessionId !== sessionId) return;
        if (msg.method === "Runtime.exceptionThrown") errors.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
      });
      // Focus emulation: pages run side by side, and only one could have the real focus.
      await Promise.all([s("Page.enable"), s("Runtime.enable"), s("Emulation.setFocusEmulationEnabled", { enabled: true })]);
      const page = {
        errors,
        async size(w, h, phone = mobile) {
          await s("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: scale, mobile: phone });
          await s("Emulation.setTouchEmulationEnabled", { enabled: phone, maxTouchPoints: phone ? 5 : 1 });
        },
        async theme(isDark) {
          await s("Emulation.setEmulatedMedia", {
            features: [
              { name: "prefers-color-scheme", value: isDark ? "dark" : "light" },
              { name: "prefers-reduced-motion", value: "reduce" },
            ],
          });
        },
        /** Runs an expression (or a function and its arguments) in the page and returns its JSON value. */
        async eval(fn, ...args) {
          const expression = typeof fn === "function" ? `(${fn})(...${JSON.stringify(args)})` : fn;
          const r = await s("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
          if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
          return r.result.value;
        },
        async goto(url) {
          await s("Page.navigate", { url });
          await until(`${url} to load`, () => page.eval(() => document.readyState === "complete"));
        },
        /** Waits for a target (see find) to be on screen. */
        async waitFor(target, ms = 6000) {
          return until(describe(target), () => page.eval(find, target), ms);
        },
        /**
         * Waits for the page to settle: fonts loaded, then no DOM changes for 120 ms (at most `ms`; a turn that keeps streaming never
         * goes quiet), then two frames so the last change is painted.
         */
        async settle(ms = 3000) {
          await page.eval(
            (quiet, cap) =>
              document.fonts.ready.then(
                () =>
                  new Promise((done) => {
                    let timer;
                    const end = setTimeout(finish, cap);
                    const obs = new MutationObserver(() => (clearTimeout(timer), (timer = setTimeout(finish, quiet))));
                    function finish() {
                      clearTimeout(timer);
                      clearTimeout(end);
                      obs.disconnect();
                      requestAnimationFrame(() => requestAnimationFrame(() => done(true)));
                    }
                    obs.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
                    timer = setTimeout(finish, quiet);
                  }),
              ),
            120,
            ms,
          );
        },
        async mouse(type, x, y) {
          await s("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: type === "mouseMoved" ? 0 : 1 });
        },
        /** A trackpad scroll at (x, y): mostly down, drifting a little sideways as a finger does. */
        async wheel(x, y, deltaX, deltaY) {
          await s("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX, deltaY });
        },
        async click(target) {
          const { x, y } = await page.waitFor(target);
          await page.mouse("mouseMoved", x, y);
          await page.mouse("mousePressed", x, y);
          await page.mouse("mouseReleased", x, y);
        },
        async hover(target) {
          const { x, y } = await page.waitFor(target);
          await page.mouse("mouseMoved", x, y);
        },
        /** Focuses the target (a click), then types: text goes in as typed characters, so the app's input handlers and menus run. */
        async type(target, text) {
          if (target) await page.click(target);
          for (const ch of text) {
            if (ch === "\n") await page.press("Enter");
            else await s("Input.dispatchKeyEvent", { type: "keyDown", text: ch, unmodifiedText: ch, key: ch });
            await s("Input.dispatchKeyEvent", { type: "keyUp", key: ch });
          }
        },
        /** A key, optionally with modifiers: press("Enter", { alt: true }). */
        async press(key, mods = {}) {
          const codes = { Enter: 13, Escape: 27, Tab: 9, ArrowDown: 40, ArrowUp: 38, Backspace: 8 };
          const modifiers = (mods.alt ? 1 : 0) | (mods.ctrl ? 2 : 0) | (mods.meta ? 4 : 0) | (mods.shift ? 8 : 0);
          const base = { key, code: key, windowsVirtualKeyCode: codes[key], nativeVirtualKeyCode: codes[key], modifiers };
          await s("Input.dispatchKeyEvent", { type: "rawKeyDown", ...base, ...(key === "Enter" ? { text: "\r" } : {}) });
          if (key === "Enter") await s("Input.dispatchKeyEvent", { type: "char", ...base, text: "\r" });
          await s("Input.dispatchKeyEvent", { type: "keyUp", ...base });
        },
        /** A raw DevTools call on this page (Network.emulateNetworkConditions, say). */
        cdp: (method, params) => s(method, params),
        async png() {
          const { data } = await s("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
          return Buffer.from(data, "base64");
        },
        async close() {
          await send("Target.disposeBrowserContext", { browserContextId }).catch(() => {});
        },
      };
      await page.size(width, height);
      await page.theme(dark);
      return page;
    },
    async close() {
      // Its profile is thrown away, so there is nothing for Chrome to save on the way out.
      const gone = proc.exitCode === null && new Promise((r) => proc.once("exit", r));
      proc.kill("SIGKILL");
      ws.close();
      await gone;
      rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}

const describe = (t) => (typeof t === "string" ? t : JSON.stringify(t));

/**
 * Runs in the page. A target is a CSS selector, { text } (an element whose own text is exactly that), { label } (aria-label,
 * placeholder or title), { has } (any element containing that text) or { before } (the control just before the one with that aria-label). Returns the centre of the first visible match, or null.
 */
function find(target) {
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden" ? r : null;
  };
  const all = (sel) => [...document.querySelectorAll(sel)];
  let els;
  if (typeof target === "string") els = all(target);
  else if (target.label)
    els = all("[aria-label],[placeholder],[title]").filter((el) => [el.getAttribute("aria-label"), el.getAttribute("placeholder"), el.getAttribute("title")].includes(target.label));
  else if (target.text) els = all("body *").filter((el) => el.textContent.trim() === target.text && ![...el.children].some((c) => c.textContent.trim() === target.text));
  else if (target.before) {
    const controls = all("button, a, [role=button]").filter(visible);
    const i = controls.findIndex((el) => el.getAttribute("aria-label") === target.before);
    els = i > 0 ? [controls[i - 1]] : [];
  } else if (target.has) els = all("body *").filter((el) => el.textContent.includes(target.has) && ![...el.children].some((c) => c.textContent.includes(target.has)));
  for (const el of els ?? []) {
    const r = visible(el);
    if (r) return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }
  return null;
}

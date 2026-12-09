/**
 * The desktop shell's contract with the page it shows (docs/desktop.md), in TypeScript: what the shell injects as
 * `window.__DORKS__`, the commands it registers (src-tauri/src/lib.rs), the events it emits (src-tauri/crates/shell-core/src/contract.rs)
 * and the routes its `dorks://` links open (shell-core's deep_link.rs). The Rust side is the source; `contract.rs`'s tests fail when
 * a command or an event here and there differ. Outside the desktop app (a plain browser tab) there is no `__TAURI__`: `isDesktop()`
 * is false and `shellConfig()` undefined.
 */

export type WindowMode = "onboarding" | "app";
export type WindowTheme = "light" | "dark" | "system";

/** `state.rs`'s `RuntimeConfig`: what the page needs to talk to the server. */
export interface RuntimeConfig {
  /** Loopback origin of the UI and API, e.g. `http://127.0.0.1:47821`. */
  apiUrl: string;
  uiPort: number;
  ownerToken: string;
  dataDir: string;
  version: string;
}

/** `shell-core`'s `ChromeInfo`, also mirrored onto `<html>` as `data-window-mode` and `--titlebar-inset-left`. */
export interface ChromeInfo {
  mode: WindowMode;
  /** Pixels to keep free at the left of the header for the traffic lights (0 when they are hidden). */
  titlebarInsetLeft: number;
}

/** `window.__DORKS__` (`state.rs`'s `WindowConfig`): the runtime config, or only `bootError` when the shell could not set the server up. */
export type WindowConfig = (RuntimeConfig | { [K in keyof RuntimeConfig]?: undefined }) & { bootError: string | null; chrome: ChromeInfo };

/** `updater.rs`'s `UpdateStatus`. `unsupported` in builds that cannot update themselves (local and unsigned ones). */
export type UpdateStatus =
  | { state: "unsupported" }
  | { state: "idle"; checking: boolean }
  /** `ready`: the shell already downloaded and verified it, so installing is only a restart. */
  | { state: "available"; version: string; notes: string | null; ready: boolean }
  | { state: "downloading"; version: string; downloaded: number; total: number | null }
  | { state: "installing"; version: string }
  | { state: "failed"; version: string; message: string };

/** `supervisor.rs`'s `Status`: the server sidecar. */
export type ServerStatus = { state: "stopped" | "starting" | "running" } | { state: "restarting"; attempt: number; reason: string } | { state: "failed"; reason: string };

/** The menu bar items the page carries out (`menu.rs`'s `page.*` ids), sent as `dorks://menu`. */
export type MenuCommand = "settings" | "new-session" | "new-nerd" | "toggle-sidebar" | "back" | "forward" | "builds" | "plugins";

/** The UI routes `deep_link.rs`'s `route_for` maps `dorks://` links to. */
export type DeepLinkRoute = `/invite/${string}` | `/auth?${string}` | "/settings/organization" | `/settings/organization?${string}` | "/settings/verification" | "/dorks" | `/dorks?${string}`;

/** `dorks://` links the page hands to Dorks Cloud as the place to come back to; `route_for` opens each. */
export const RETURN_LINKS = {
  /** A cloud org's GitHub App install, started from a new session (`new`) or from Settings › Organization (`settings`). */
  github: (from: "new" | "settings") => `dorks://github?from=${from}`,
  /** Connecting Neon from Settings › Verification. */
  neon: "dorks://prodlike",
} as const;

/** Every command the shell registers: its arguments and what it resolves to. A command that fails rejects with a message string. */
export interface Commands {
  open_url: { args: { url: string }; result: void };
  copy_text: { args: { text: string }; result: void };
  /** Whether dorks are working, and whether an active automation has a schedule (left out until the automations are known). Resolves to whether the Mac is held awake. */
  set_window_mode: { args: { mode: WindowMode }; result: void };
  set_window_theme: { args: { theme: WindowTheme }; result: void };
  /** The docked Sessions sidebar's width in px, 0 while none shows. The shell puts its native material behind that column. */
  set_sidebar_width: { args: { width: number }; result: void };
  /** Whether the shell shows its full-window material under the page, on only while the page card is see-through. */
  set_page_glass: { args: { on: boolean }; result: void };
  /** The route of a link that arrived while nothing listened, once. */
  take_open_route: { args: undefined; result: DeepLinkRoute | null };
  update_status: { args: undefined; result: UpdateStatus };
  /** Resolves only if it failed to start; progress arrives as `dorks://update`. */
  install_update: { args: undefined; result: void };
  server_status: { args: undefined; result: ServerStatus };
  restart_server: { args: undefined; result: void };
  open_data_dir: { args: undefined; result: void };
}

/** Every event the shell emits, with its payload. */
export interface Events {
  /** A `dorks://` link arrived; take it with `take_open_route`. */
  "dorks://open-route": DeepLinkRoute;
  /** `window.__DORKS__` was replaced. */
  "dorks://runtime-config": WindowConfig;
  "dorks://update": UpdateStatus;
  "dorks://server-status": ServerStatus;
  /** A menu bar item was chosen; the shell has shown the window. */
  "dorks://menu": MenuCommand;
}

interface TauriMenu {
  popup: () => Promise<void>;
  close: () => Promise<void>;
}

/** The parts of Tauri's `withGlobalTauri` API the page uses. */
interface TauriGlobal {
  core: { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> };
  event: { listen: (event: string, handler: (event: { payload: unknown }) => void) => Promise<() => void> };
  menu: { Menu: { new: (opts: { items: unknown[] }) => Promise<TauriMenu> } };
}

declare global {
  interface Window {
    __DORKS__?: WindowConfig;
    __TAURI__?: TauriGlobal;
  }
}

export const isDesktop = () => !!window.__TAURI__;

export const shellConfig = (): WindowConfig | undefined => window.__DORKS__;

export function invoke<C extends keyof Commands>(command: C, ...args: Commands[C]["args"] extends undefined ? [] : [Commands[C]["args"]]): Promise<Commands[C]["result"]> {
  const tauri = window.__TAURI__;
  if (!tauri) return Promise.reject(new Error("not running in the desktop app"));
  return tauri.core.invoke(command, args[0]) as Promise<Commands[C]["result"]>;
}

/** Calls `handler` with every `event` until the returned unsubscribe runs (a no-op outside the desktop app). */
export function listen<E extends keyof Events>(event: E, handler: (payload: Events[E]) => void): () => void {
  const tauri = window.__TAURI__;
  if (!tauri) return () => {};
  let off: (() => void) | undefined;
  let closed = false;
  void tauri.event.listen(event, (e) => handler(e.payload as Events[E])).then((unlisten) => (closed ? unlisten() : (off = unlisten)));
  return () => {
    closed = true;
    off?.();
  };
}

/** Tauri's native menus (`Menu.new`), or undefined outside the desktop app. */
export const nativeMenu = () => window.__TAURI__?.menu;

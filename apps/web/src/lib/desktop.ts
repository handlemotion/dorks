import { invoke, isDesktop, listen, shellConfig, type Commands, type DeepLinkRoute, type MenuCommand, type UpdateStatus, type WindowMode, type WindowTheme } from '@dorks/desktop/shell'

/**
 * The page's side of the desktop shell (the contract is `@dorks/desktop/shell`). Everything here is a no-op or `undefined` in a plain
 * browser, so the same build runs in the Tauri webview and in a tab. The UI ships inside the shell it runs in, so every command
 * exists; a failure is a real one.
 */
export { isDesktop, shellConfig, type UpdateStatus } from '@dorks/desktop/shell'

/** Runs a command whose answer nobody waits for; a failure is logged. */
function send<C extends keyof Commands>(command: C, args: Commands[C]['args']) {
  if (!isDesktop()) return
  const call = invoke as (command: C, args: Commands[C]['args']) => Promise<unknown>
  void call(command, args).catch((e: unknown) => console.error(`desktop: ${command} failed`, e))
}

/** Opens a web page in the default browser: through the shell in the desktop app, where WKWebView can drop `window.open`. */
export function openExternal(url: string) {
  if (isDesktop()) {
    // Older desktop shells (v0.60.0) loaded the hosted UI without app-command ACL or window.__DORKS__.
    // Call window.open synchronously inside the click gesture so Tauri's on_new_window opens the OS browser.
    if (!shellConfig()) {
      window.open(url, '_blank', 'noopener,noreferrer')
      return
    }
    void invoke('open_url', { url }).catch((e: unknown) => {
      console.error('desktop: open_url failed', e)
      window.open(url, '_blank', 'noopener,noreferrer')
    })
  } else if (window.__DORKS_PHONE__) {
    window.ReactNativeWebView?.postMessage(JSON.stringify({ kind: 'external', url, channel: window.__DORKS_PHONE__.channel }))
  } else {
    window.open(url, '_blank', 'noopener,noreferrer')
  }
}

/** Copies `text` with the shell's clipboard, which WebKit's user-gesture rule does not apply to. Rejects in a browser. */
export const copyNative = (text: string): Promise<void> => invoke('copy_text', { text })

/** Returns the external URL to open in the OS browser for an anchor click, or null when the link should stay inside the app. */
export function externalLinkHref(rawHref: string | null, resolvedHref: string, target: string, pageOrigin: string): string | null {
  if (!rawHref || rawHref.startsWith('#')) return null
  let url: URL
  try {
    url = new URL(resolvedHref)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:' && url.protocol !== 'mailto:') return null
  if (url.origin === pageOrigin && target !== '_blank') return null
  return url.href
}

/**
 * In the desktop app (WKWebView on macOS), single-clicking `target="_blank"` links can be dropped unless opened through the shell.
 * Intercept plain left-clicks on external anchors and hand them straight to `openExternal`; Cmd/middle-clicks still hit `on_new_window`.
 */
export function installDesktopLinkHandler() {
  if (!isDesktop() && !window.__DORKS_PHONE__) return
  document.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    const anchor = e.target instanceof Element ? e.target.closest('a[href]') : null
    if (!(anchor instanceof HTMLAnchorElement)) return
    const href = externalLinkHref(anchor.getAttribute('href'), anchor.href, anchor.target, window.location.origin)
    if (!href) return
    e.preventDefault()
    openExternal(href)
  })
}

/** `onboarding` hides the traffic lights, `app` shows them. Safe to call repeatedly. */
export const setWindowMode = (mode: WindowMode) => send('set_window_mode', { mode })

/** Tells the shell which appearance the app wants (`light`, `dark`, or `system` to follow the OS), so the native title bar and `prefers-color-scheme` match it. */
export const setWindowTheme = (theme: WindowTheme) => send('set_window_theme', { theme })

/** A link's route not handled yet, and the listeners mounted now (the newest handles it). */
let unhandled: DeepLinkRoute | null = null
const routeListeners: ((route: DeepLinkRoute) => void)[] = []

function deliver() {
  const handler = routeListeners.at(-1)
  if (!unhandled || !handler) return
  const route = unhandled
  unhandled = null
  handler(route)
}

/** Takes the shell's pending route (a link that came while nothing listened) into `unhandled`, then hands it on. */
function drainShell() {
  void invoke('take_open_route').then((route) => {
    if (route) unhandled = route
    deliver()
  })
}

/**
 * `dorks://` links the desktop app receives (an invitation or a hosted sign-in callback; docs/desktop.md "Links"), as UI routes. Each subscription
 * first asks the shell for a link that arrived while nothing listened (the one that launched the app, or one that came during a gate
 * screen), then follows new ones. A route is handled once, by the newest listener mounted when it is ready, so a remount (or React's
 * double mount in development) neither loses it nor opens it twice. Returns an unsubscribe.
 */
export function onOpenRoute(handler: (route: DeepLinkRoute) => void): () => void {
  if (!isDesktop()) return () => {}
  routeListeners.push(handler)
  drainShell()
  const off = listen('dorks://open-route', drainShell)
  return () => {
    off()
    const i = routeListeners.lastIndexOf(handler)
    if (i >= 0) routeListeners.splice(i, 1)
  }
}

/** Calls `handler` with each menu bar item the page carries out (New Session, Settings…, Toggle Sidebar…). Returns an unsubscribe. */
export const onMenuCommand = (handler: (command: MenuCommand) => void) => listen('dorks://menu', handler)

/** Calls `handler` when the shell replaces `window.__DORKS__` (after the window chrome changed). Returns an unsubscribe. */
export const onRuntimeConfig = (handler: () => void) => listen('dorks://runtime-config', handler)

/** The current update status; `unsupported` outside the app. */
export const updateStatus = (): Promise<UpdateStatus> => (isDesktop() ? invoke('update_status') : Promise.resolve({ state: 'unsupported' }))

/** Calls `handler` with every change of the update status. Returns an unsubscribe. */
export const onUpdateStatus = (handler: (status: UpdateStatus) => void) => listen('dorks://update', handler)

/** Downloads and installs the offered update, then the app relaunches. Progress arrives through `onUpdateStatus`. */
export async function installUpdate(): Promise<void> {
  try {
    await invoke('install_update')
  } catch (e) {
    throw new Error(typeof e === 'string' ? e : 'Could not install the update.')
  }
}

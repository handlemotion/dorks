import { invoke, isDesktop, listen, type Commands, type DeepLinkRoute, type MenuCommand, type UpdateStatus, type WindowMode } from '@dorks/desktop/shell'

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

/** Whether the shell's full-window glass is on under the page. */
let pageGlass = false

/**
 * Shows or hides the native glass the macOS shell keeps under the whole page, and marks <html> `data-page-glass` so the frame's grey
 * goes clear and the page card frosts over it. The shell draws it flat while Dorks is in the background, and the frame turns it off
 * when it goes. Only where the shell provides it (`data-native-sidebar`).
 */
export function setPageGlass(on: boolean) {
  const root = document.documentElement
  if (!root.hasAttribute('data-native-sidebar') || on === pageGlass) return
  pageGlass = on
  root.toggleAttribute('data-page-glass', on)
  send('set_page_glass', { on })
}

/** The glass width last sent to the shell, and the narrower one waiting for the page to paint (`GLASS_SHRINK_DELAY`). */
let sidebarGlass = -1
let glassShrink: { px: number; timer: number } | undefined

/**
 * How far the glass runs on under the page, which is opaque. The clear 1px divider and a fractional sidebar width would otherwise leave
 * a strip of bare desktop between the glass and the page: a dark line down the sidebar's edge.
 */
const GLASS_UNDERLAP = 12

/**
 * How long a narrower glass waits before it reaches the shell. WebKit paints in its own process, so AppKit can shrink or hide the glass
 * frames before the window shows the page that no longer needs it: collapsing the sidebar flashed the bare window down its column.
 * Glass left wider than the column sits under the opaque page and shows nowhere, so only shrinking waits; growing goes at once.
 */
const GLASS_SHRINK_DELAY = 150

/**
 * Sizes the native glass the macOS shell keeps behind the docked Sessions sidebar to its column (0 hides it), plus `GLASS_UNDERLAP`.
 * Only where the shell provides it (`data-native-sidebar` on <html>).
 */
export function setSidebarGlass(width: number) {
  if (!document.documentElement.hasAttribute('data-native-sidebar')) return
  // Over the page glass the strip past the column is glass already, so the sidebar's glass stops at the column.
  const px = width > 0 ? Math.ceil(width) + (pageGlass ? 0 : GLASS_UNDERLAP) : 0
  if (px === glassShrink?.px) return
  window.clearTimeout(glassShrink?.timer)
  glassShrink = undefined
  if (px === sidebarGlass) return
  const apply = () => {
    glassShrink = undefined
    sidebarGlass = px
    send('set_sidebar_width', { width: px })
  }
  if (sidebarGlass >= 0 && px < sidebarGlass) glassShrink = { px, timer: window.setTimeout(apply, GLASS_SHRINK_DELAY) }
  else apply()
}

/** Opens a web page in the default browser: through the shell in the desktop app, where WKWebView can drop `window.open`. */
export function openExternal(url: string) {
  if (isDesktop()) send('open_url', { url })
  else if (window.__DORKS_PHONE__) window.ReactNativeWebView?.postMessage(JSON.stringify({ kind: 'external', url, channel: window.__DORKS_PHONE__.channel }))
  else window.open(url, '_blank', 'noopener,noreferrer')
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

/** The window follows the app's theme, not the OS's, so the native title bar and the page's `prefers-color-scheme` match it. */
export const setWindowTheme = (theme: 'light' | 'dark') => send('set_window_theme', { theme })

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

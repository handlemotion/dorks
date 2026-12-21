import { isDesktop, shellConfig, type RuntimeConfig } from '@dorks/desktop/shell'

export interface Connection {
  serverUrl: string
  token: string
  source: 'desktop' | 'dev' | 'web'
}

export const STORAGE_URL = 'dorks.dev.serverUrl'
export const STORAGE_TOKEN = 'dorks.dev.token'

/** The Dorks Cloud API origin used by the hosted web app (`https://api.dorks.build` in production). */
export const DEFAULT_CLOUD_URL = 'https://api.dorks.build'

export function webCloudUrl(): string {
  const raw = (import.meta.env.VITE_CLOUD_URL as string | undefined) || DEFAULT_CLOUD_URL
  return raw.replace(/\/+$/, '')
}

interface ResolveInput {
  desktop?: Partial<Pick<RuntimeConfig, 'apiUrl' | 'ownerToken'>>
  /** True when running inside the Tauri desktop shell (`window.__TAURI__`). Never fall back to browser direct-cloud mode. */
  isDesktopShell?: boolean
  storage: Pick<Storage, 'getItem' | 'setItem'>
  search: string
  dev: boolean
  /** When set, plain browsers with no desktop shell or dev companion connect directly to Dorks Cloud. */
  cloudUrl?: string | null
}

/** The shell provides the companion connection; Vite dev accepts the launch URL; plain browsers connect directly to Dorks Cloud. */
export function resolveConnection({ desktop, isDesktopShell, storage, search, dev, cloudUrl }: ResolveInput): Connection | null {
  if (desktop?.apiUrl && desktop.ownerToken) return { serverUrl: desktop.apiUrl, token: desktop.ownerToken, source: 'desktop' }
  if (isDesktopShell) return null
  if (!dev) return cloudUrl ? { serverUrl: cloudUrl.replace(/\/+$/, ''), token: '', source: 'web' } : null

  const q = new URLSearchParams(search)
  const server = q.get('server')
  const launchToken = q.get('token')
  if (server && launchToken && URL.canParse(server)) {
    const { origin, protocol } = new URL(server)
    if (protocol === 'http:' || protocol === 'https:') {
      storage.setItem(STORAGE_URL, origin)
      storage.setItem(STORAGE_TOKEN, launchToken)
    }
  }

  const serverUrl = storage.getItem(STORAGE_URL)
  const token = storage.getItem(STORAGE_TOKEN)
  if (serverUrl && token) return { serverUrl, token, source: 'dev' }
  return cloudUrl ? { serverUrl: cloudUrl.replace(/\/+$/, ''), token: '', source: 'web' } : null
}

export function currentConnection(): Connection | null {
  const desktop = isDesktop()
  const config = desktop || import.meta.env.DEV ? shellConfig() : undefined
  const found = resolveConnection({
    desktop: config,
    isDesktopShell: desktop,
    storage: sessionStorage,
    search: location.search,
    dev: import.meta.env.DEV,
    cloudUrl: webCloudUrl(),
  })
  if (import.meta.env.DEV && new URLSearchParams(location.search).has('token')) history.replaceState(null, '', location.pathname + location.hash)
  return found && !desktop && found.source === 'desktop' ? { ...found, source: 'dev' } : found
}

/**
 * Whether this browser runs on the server's computer: a server reached at a loopback address can only be. Only then can it load a
 * CLI's localhost sign-in redirect; elsewhere (a phone, a preview, another computer) a sign-in needs a way that works from any browser.
 */
export function browserOnServer(serverUrl = currentConnection()?.serverUrl): boolean {
  if (!serverUrl) return false
  try {
    return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(serverUrl).hostname)
  } catch {
    return false
  }
}

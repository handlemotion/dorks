import { isDesktop, shellConfig, type RuntimeConfig } from '@dorks/desktop/shell'

export interface Connection {
  serverUrl: string
  token: string
  source: 'desktop' | 'dev'
}

export const STORAGE_URL = 'dorks.dev.serverUrl'
export const STORAGE_TOKEN = 'dorks.dev.token'

interface ResolveInput {
  desktop?: Partial<Pick<RuntimeConfig, 'apiUrl' | 'ownerToken'>>
  storage: Pick<Storage, 'getItem' | 'setItem'>
  search: string
  dev: boolean
}

/** The shell provides the companion connection. Only Vite dev accepts the launch URL printed by the dev runner. */
export function resolveConnection({ desktop, storage, search, dev }: ResolveInput): Connection | null {
  if (desktop?.apiUrl && desktop.ownerToken) return { serverUrl: desktop.apiUrl, token: desktop.ownerToken, source: 'desktop' }
  if (!dev) return null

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
  return serverUrl && token ? { serverUrl, token, source: 'dev' } : null
}

export function currentConnection(): Connection | null {
  const desktop = isDesktop()
  const config = desktop || import.meta.env.DEV ? shellConfig() : undefined
  const found = resolveConnection({ desktop: config, storage: sessionStorage, search: location.search, dev: import.meta.env.DEV })
  if (import.meta.env.DEV && new URLSearchParams(location.search).has('token')) history.replaceState(null, '', location.pathname + location.hash)
  return found && !desktop ? { ...found, source: 'dev' } : found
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

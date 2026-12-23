import { useState } from 'react'
import { ServerIcon } from '@dorks/ui/icons'
import type { McpServerView } from '@dorks/client'

function faviconOf(server: McpServerView) {
  if (server.transport !== 'http' || !server.url) return undefined
  try {
    const { protocol, hostname, origin } = new URL(server.url)
    if (protocol !== 'https:') return undefined
    // Mobbin serves its mark on the website, while its MCP endpoint is on the API host.
    return hostname === 'api.mobbin.com' ? 'https://mobbin.com/favicon.ico' : `${origin}/favicon.ico`
  } catch {
    return undefined
  }
}

/** Fetches only an origin's favicon, without sending the MCP path, credentials or enclosing page URL. */
export function CustomPluginIcon({ server }: { server: McpServerView }) {
  const src = faviconOf(server)
  return src ? <Favicon key={src} src={src} /> : <ServerIcon aria-hidden className="size-3.5 text-muted-foreground" />
}

function Favicon({ src }: { src: string }) {
  const [failed, setFailed] = useState(false)
  return failed ? (
    <ServerIcon aria-hidden className="size-3.5 text-muted-foreground" />
  ) : (
    <img src={src} alt="" referrerPolicy="no-referrer" className="size-3.5 shrink-0 rounded-sm object-contain" onError={() => setFailed(true)} />
  )
}

import { createContext, useContext, useSyncExternalStore } from 'react'
import { FileIcon } from '@dorks/ui/icons'
import type { MarkdownFileLinkProps } from '@dorks/ui/markdown'

// A file the agent linked in a message (`[fill-doppler.md](docs/operations/fill-doppler.md)`, `[card.png](/tmp/card.png)`): its icon
// and name in the link blue, inline in the sentence. A click opens it from the session's box in its own Chat details tab
// (chat-details/FileView.tsx). Where nothing can open it (a worker inside a dork's panel, a narrow window) it is plain text.

/** How the thread opens a linked file; absent where there is no Chat details to show it in. */
export const OpenFile = createContext<((path: string) => void) | undefined>(undefined)

export function FileLink({ path, text }: MarkdownFileLinkProps) {
  const open = useContext(OpenFile)
  const content = (
    <>
      <FileIcon aria-hidden className="mr-[0.2em] inline size-[0.95em] align-[-0.1em]" />
      {text}
    </>
  )
  if (!open)
    return (
      <span className="wrap-anywhere" title={path}>
        {content}
      </span>
    )
  return (
    <button
      type="button"
      title={path}
      onClick={() => open(path)}
      className="inline cursor-pointer text-left font-medium wrap-anywhere text-link hover:underline hover:decoration-link/40 hover:underline-offset-2"
    >
      {content}
    </button>
  )
}

/** The thread asked Chat details to open a file: bumped per ask, so the panel can act on one it mounts after (it was hidden). */
let request = { n: 0, path: '' }
const listeners = new Set<() => void>()
export function requestFile(path: string) {
  request = { n: request.n + 1, path }
  for (const l of listeners) l()
}
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => void listeners.delete(l)
}
export const useFileRequest = () =>
  useSyncExternalStore(
    subscribe,
    () => request,
    () => request,
  )

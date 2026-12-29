import type { SharedFile } from '@dorks/shared'
import type { ThreadResponse } from '../../../mobile/src/lib/threadProtocol'
import { postToHost } from './transport'

/** In the iPhone app a web view cannot save a file: the app downloads it, signed in, and opens the share sheet with it. */
export const onPhone = () => typeof window !== 'undefined' && !!window.__DORKS_PHONE__?.channel

type Waiting = { resolve: () => void; reject: (e: Error) => void }
const waiting = new Map<string, Waiting[]>()

/** Resolves once the app has the file and the share sheet opens. */
export function shareFileOnPhone({ id, name }: SharedFile): Promise<void> {
  return new Promise((resolve, reject) => {
    waiting.set(id, [...(waiting.get(id) ?? []), { resolve, reject }])
    postToHost({ kind: 'file', file: id, name })
  })
}

export function receiveFile({ file, error }: Extract<ThreadResponse, { kind: 'file' }>) {
  for (const w of waiting.get(file) ?? []) error ? w.reject(new Error(error)) : w.resolve()
  waiting.delete(file)
}

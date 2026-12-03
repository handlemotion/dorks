import type { ThreadConfig, ThreadRequest, ThreadResponse } from '../../../mobile/src/lib/threadProtocol'

declare global {
  interface Window {
    dorksPhoneFetch?: typeof fetch
    __DORKS_PHONE__?: ThreadConfig
    ReactNativeWebView?: { postMessage(data: string): void }
    receiveDorksPhoneMessage?: (message: ThreadResponse) => void
  }
}

/** Posts to the native host from the thread's components (connectPhone's transport has the channel too). */
export function postToHost(message: ThreadRequest) {
  const channel = window.__DORKS_PHONE__?.channel
  if (channel) window.ReactNativeWebView?.postMessage(JSON.stringify({ ...message, channel }))
}

export function phoneTransport(config: ThreadConfig) {
  function post(message: ThreadRequest) {
    window.ReactNativeWebView?.postMessage(JSON.stringify({ ...message, channel: config.channel }))
  }

  let sequence = 0
  type Reply = Extract<ThreadResponse, { id: number }>
  const requests = new Map<number, (reply: Reply) => void>()
  const fetchInShell: typeof fetch = async (input, init) => {
    const request = new Request(input, init)
    const type = request.headers.get('content-type')
    const binary = !!type && type !== 'application/json'
    const body = request.body ? (binary ? await base64(await request.blob()) : await request.text()) : undefined
    const { signal } = request
    signal.throwIfAborted()
    const id = ++sequence
    return new Promise<Response>((resolve, reject) => {
      let controller: ReadableStreamDefaultController<Uint8Array>
      let receivedHead = false
      const finish = () => {
        requests.delete(id)
        signal.removeEventListener('abort', abort)
      }
      const cancel = () => {
        finish()
        post({ kind: 'cancel', id })
      }
      const fail = (error: unknown) => {
        if (receivedHead) controller.error(error)
        else reject(error)
      }
      const abort = () => {
        cancel()
        fail(signal.reason)
      }
      const stream = new ReadableStream<Uint8Array>({
        start: (c) => {
          controller = c
        },
        cancel,
      })
      const encoder = new TextEncoder()
      requests.set(id, (reply) => {
        switch (reply.kind) {
          case 'head':
            receivedHead = true
            resolve(
              new Response([204, 205, 304].includes(reply.status) ? null : stream, {
                status: reply.status,
                headers: reply.contentType ? { 'content-type': reply.contentType } : undefined,
              }),
            )
            break
          case 'chunk':
            controller.enqueue(reply.binary ? Uint8Array.from(atob(reply.text), (char) => char.charCodeAt(0)) : encoder.encode(reply.text))
            break
          case 'end':
            finish()
            controller.close()
            break
          case 'error':
            finish()
            fail(new TypeError('Could not reach the workspace'))
            break
        }
      })
      signal.addEventListener('abort', abort, { once: true })
      post({ kind: 'fetch', id, url: request.url, method: request.method, headers: Object.fromEntries(request.headers), body, binary })
    })
  }
  return {
    post,
    fetch: fetchInShell,
    receive: (message: Reply) => requests.get(message.id)?.(message),
  }
}

function base64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(reader.error)
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.readAsDataURL(blob)
  })
}

/** Cloud-hosted images require the same workspace credentials as the API. */
export function phoneImageFetch(src: string): typeof fetch | undefined {
  const base = window.__DORKS_PHONE__?.baseUrl
  if (base && src.startsWith(base + '/api/images/')) return window.dorksPhoneFetch
}

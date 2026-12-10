import { deviceContext } from '@dorks/client'
import type { MessageContext, MessageLocation } from '@dorks/shared'

// The iPhone app's coarse location for the message being sent (apps/mobile lib/location.ts): it comes with the native composer's
// `send` and goes with that message alone, so turning Share Location off takes effect on the next one.
let sending: MessageLocation | undefined

/** Runs one native send with the location it carried (none while the owner does not share it). */
export async function withSendLocation<T>(location: MessageLocation | undefined, send: () => Promise<T>): Promise<T> {
  sending = location
  try {
    return await send()
  } finally {
    sending = undefined
  }
}

/** The thread client's message context: the web view's time zone and locale, and the phone's location for a native send. */
export const phoneMessageContext = (): MessageContext | undefined => {
  const device = deviceContext()
  return sending ? { ...device, location: sending } : device
}

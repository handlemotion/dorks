// Where a composer's dictation comes from (docs/dictation.md): whether it is offered and what it runs on (the plan, the member's
// own key, neither), a grant for each recording, the end of a recording on the plan, and saving the member's key. The app provides
// it from the client (the Worker, or the mock server); the design demo provides the scripted one. With no provider above it a composer has no mic.
import { createContext, useContext, useMemo, type ReactNode } from 'react'
import { toAppError, type DictationGrant, type DictationSettings } from '@dorks/shared'
import { useDorksClient, useSettings } from '@dorks/client/react'
import { DictationFailed } from './session'

export type DictationHost = {
  settings: DictationSettings
  /** A grant for one recording, for the member's languages. Rejects with DictationFailed. */
  grant: (languages: readonly string[]) => Promise<DictationGrant>
  /** A recording on the plan is over, after this many seconds of listening: the server logs it. */
  end?: (seconds: number) => void
  /** Saves the member's key ("" forgets it). */
  saveKey: (key: string) => Promise<void>
}

const Host = createContext<DictationHost | null>(null)
export const useDictationHost = () => useContext(Host)

export function DictationHostProvider({ host, children }: { host: DictationHost | null; children: ReactNode }) {
  return <Host value={host}>{children}</Host>
}

/** The server's refusals as the composer's: "not_configured" (no key, or one the provider no longer takes) opens the Connect dialog. */
export function grantFailure(e: unknown): DictationFailed {
  const error = toAppError(e)
  return new DictationFailed(error.code === 'not_configured' ? 'not-connected' : 'unavailable', error.message)
}

/** Dictation from the connected server: offered when its settings say so (a cloud workspace; not a local server or an older Worker). */
export function ClientDictation({ children }: { children: ReactNode }) {
  const settings = useSettings()?.dictation
  const { actions } = useDorksClient()
  const provider = settings?.provider
  const connected = settings?.connected
  const via = settings?.via
  const host = useMemo<DictationHost | null>(
    () =>
      provider === undefined
        ? null
        : {
            settings: { provider, connected: !!connected, ...(via ? { via } : {}) },
            grant: (languages) =>
              actions.startDictation(languages).catch((e: unknown) => {
                throw grantFailure(e)
              }),
            end: (seconds) => void actions.endDictation(seconds),
            saveKey: (key) => actions.setDictationKey(key),
          },
    [provider, connected, via, actions],
  )
  return <DictationHostProvider host={host}>{children}</DictationHostProvider>
}

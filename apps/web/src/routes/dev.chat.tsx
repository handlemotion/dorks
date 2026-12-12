import { createFileRoute, lazyRouteComponent, notFound } from '@tanstack/react-router'

/** A search flag that is set: `1` in the URL, or true. */
const on = (v: unknown) => v === '1' || v === 1 || v === true

export const Route = createFileRoute('/dev/chat')({
  beforeLoad: () => {
    if (!import.meta.env.DEV) throw notFound()
  },
  validateSearch: (
    s: Record<string, unknown>,
  ): { dork?: string; look?: 'messages'; worker?: boolean; connect?: boolean; send?: boolean; picker?: boolean; dictate?: boolean | 'off' | 'mic'; restarted?: boolean } => ({
    ...(typeof s.dork === 'string' ? { dork: s.dork } : {}),
    // `look=messages`: a dork's thread, bubbles and a ball in the left rail, instead of the coding transcript.
    ...(s.look === 'messages' ? { look: 'messages' as const } : {}),
    ...(on(s.worker) ? { worker: true } : {}),
    // `connect=1`: a new dork's thread before its owner connected a model: its one line and the connect card.
    ...(on(s.connect) ? { connect: true } : {}),
    // `send=1`: the thread ends on a message still sending and one that could not be sent.
    ...(on(s.send) ? { send: true } : {}),
    // `restarted=1`: a worker whose box restarted while four subagents ran: their calls never got a result, and it works on after it.
    ...(on(s.restarted) ? { restarted: true } : {}),
    // `picker=1`: the composer's model picker opens on load, for a preview link that lands on it.
    ...(on(s.picker) ? { picker: true } : {}),
    // `dictate=1`: the composer starts dictating on load, on the scripted provider (no microphone). `dictate=off`: no key saved, so the mic opens Connect.
    // `dictate=mic`: the real microphone (permission, level, the blocked line) with no speech-to-text behind it, so it stops after a few seconds.
    ...(on(s.dictate) ? { dictate: true } : s.dictate === 'off' || s.dictate === 'mic' ? { dictate: s.dictate } : {}),
  }),
  component: import.meta.env.DEV ? lazyRouteComponent(() => import('./-dev-chat-demo'), 'Demo') : undefined,
})

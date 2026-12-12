import { createFileRoute, lazyRouteComponent, notFound } from '@tanstack/react-router'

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
    ...(s.worker === '1' || s.worker === 1 || s.worker === true ? { worker: true } : {}),
    // `connect=1`: a new dork's thread before its owner connected a model: its one line and the connect card.
    ...(s.connect === '1' || s.connect === 1 || s.connect === true ? { connect: true } : {}),
    // `send=1`: the thread ends on a message still sending and one that could not be sent.
    ...(s.send === '1' || s.send === 1 || s.send === true ? { send: true } : {}),
    // `restarted=1`: a worker whose box restarted while four subagents ran: their calls never got a result, and it works on after it.
    ...(s.restarted === '1' || s.restarted === 1 || s.restarted === true ? { restarted: true } : {}),
    // `picker=1`: the composer's model picker opens on load, for a preview link that lands on it.
    ...(s.picker === '1' || s.picker === 1 || s.picker === true ? { picker: true } : {}),
    // `dictate=1`: the composer starts dictating on load, on the scripted provider (no microphone). `dictate=off`: no key saved, so the mic opens Connect.
    // `dictate=mic`: the real microphone (permission, level, the blocked line) with no speech-to-text behind it, so it stops after a few seconds.
    ...(s.dictate === '1' || s.dictate === 1 || s.dictate === true ? { dictate: true } : s.dictate === 'off' || s.dictate === 'mic' ? { dictate: s.dictate } : {}),
  }),
  component: import.meta.env.DEV ? lazyRouteComponent(() => import('./-dev-chat-demo'), 'Demo') : undefined,
})

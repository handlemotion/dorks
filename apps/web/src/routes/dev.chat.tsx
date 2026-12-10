import { createFileRoute, lazyRouteComponent, notFound } from '@tanstack/react-router'

export const Route = createFileRoute('/dev/chat')({
  beforeLoad: () => {
    if (!import.meta.env.DEV) throw notFound()
  },
  validateSearch: (s: Record<string, unknown>): { dork?: string; look?: 'messages'; worker?: boolean } => ({
    ...(typeof s.dork === 'string' ? { dork: s.dork } : {}),
    // `look=messages`: a dork's thread, bubbles and a ball in the left rail, instead of the coding transcript.
    ...(s.look === 'messages' ? { look: 'messages' as const } : {}),
    ...(s.worker === '1' || s.worker === 1 || s.worker === true ? { worker: true } : {}),
  }),
  component: import.meta.env.DEV ? lazyRouteComponent(() => import('./-dev-chat-demo'), 'Demo') : undefined,
})

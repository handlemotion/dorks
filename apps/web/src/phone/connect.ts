import { createMemoryHistory } from '@tanstack/react-router'
import { createClient } from '@dorks/client'
import type { CloudPlace } from '../components/CloudPlace'
import { createPhoneRouter } from './router'
import { phoneTransport } from './transport'
import { receiveComposer } from './composer'
import { receiveImages } from './images'
import { receiveFile } from './files'
import { receiveNewTab } from './newTab'
import { receiveSelectPanel } from './panel'
import { receiveScrollToEnd } from './jump'
import { pinDocument, setInsets, setKeyboard } from './viewport'
import type { Dork } from '@dorks/client'
import { INITIAL_THREAD_PAGE_SIZE, type ThreadConfig, type ThreadPage } from '../../../mobile/src/lib/threadProtocol'

function seedSession(client: ReturnType<typeof createClient>, id: string, seed: { dork?: Dork; page?: ThreadPage; pending?: string[] }) {
  if (seed.dork?.id === id) client.dork(id).seed(seed.dork)
  if (seed.page) client.events(id).seed(seed.page.events)
  if (seed.pending?.length) for (const text of seed.pending) client.events(id).show(text)
}

export function connectPhone(config: ThreadConfig) {
  document.documentElement.dataset.phoneThread = ''
  if (config.surface === 'solid') document.documentElement.dataset.phoneSurface = 'solid'
  else document.documentElement.removeAttribute('data-phone-surface')
  document.documentElement.removeAttribute('data-inactive')
  pinDocument()
  if (config.insets) setInsets(config.insets)
  const transport = phoneTransport(config)
  window.dorksPhoneFetch = transport.fetch
  const client = createClient({
    baseUrl: config.baseUrl,
    imageBaseUrl: config.baseUrl + '/api',
    token: '',
    clientId: config.channel,
    fetch: transport.fetch,
    cloud: config.realtimeUrl ? { realtimeUrl: config.realtimeUrl, presence: config.presence } : undefined,
    pageSize: INITIAL_THREAD_PAGE_SIZE,
    olderPageSize: 400,
    keepIdleFeeds: 15,
  })
  const history = createMemoryHistory({ initialEntries: ['/dorks?dork=' + encodeURIComponent(config.session)] })
  const router = createPhoneRouter(history)
  let session = config.session
  let active = true
  let unwatchPending: (() => void) | undefined
  const watchPending = (id: string, pending?: string[]) => {
    unwatchPending?.()
    unwatchPending = undefined
    if (!pending?.length) return
    const feed = client.events(id)
    const hasContent = () => {
      const { view, canLoadMore } = feed.getSnapshot()
      return canLoadMore || view.blocks.some((b) => !('send' in b) || !b.send)
    }
    if (hasContent()) {
      transport.post({ kind: 'pendingCleared', session: id })
      return
    }
    unwatchPending = feed.subscribe(() => {
      if (!hasContent()) return
      unwatchPending?.()
      unwatchPending = undefined
      transport.post({ kind: 'pendingCleared', session: id })
    })
  }
  router.subscribe('onResolved', ({ toLocation }) => {
    if (toLocation.pathname !== '/dorks') return
    const id = (toLocation.search as { dork?: string }).dork
    if (id === session) return
    unwatchPending?.()
    unwatchPending = undefined
    session = id ?? ''
    transport.post({ kind: 'session', id: id ?? null })
  })
  const setActive = (next: boolean) => {
    document.documentElement.toggleAttribute('data-inactive', !next)
    if (!active && next) {
      client.reconnect()
      if (session) client.prefetchDork(session)
    }
    active = next
  }
  window.receiveDorksPhoneMessage = (message) => {
    switch (message.kind) {
      case 'session':
        if (message.id !== session || router.state.location.pathname !== '/dorks') {
          session = message.id
          seedSession(client, session, message)
          watchPending(session, message.pending)
          client.prefetchDork(session)
          void router.navigate({ to: '/dorks', search: { dork: session }, replace: true })
        } else {
          seedSession(client, session, message)
          watchPending(session, message.pending)
        }
        break
      case 'appearance':
        window.dispatchEvent(new CustomEvent('phone-appearance', { detail: message.value }))
        break
      case 'active':
        setActive(message.value)
        break
      case 'draft':
      case 'send':
      case 'stop':
      case 'model':
      case 'uploaded':
        receiveComposer(message)
        break
      case 'images':
        receiveImages(message)
        break
      case 'file':
        receiveFile(message)
        break
      case 'insets':
        setInsets(message.value)
        break
      case 'keyboard':
        setKeyboard(message)
        break
      case 'scrollToEnd':
        receiveScrollToEnd(message.session)
        break
      case 'newTab':
        receiveNewTab()
        break
      case 'selectPanel':
        receiveSelectPanel(message.key)
        break
      default:
        transport.receive(message)
    }
  }
  // Seed the host's row, cached page, and optimistic initial messages so the thread draws immediately before any read lands.
  seedSession(client, session, config)
  watchPending(session, config.pending)
  client.prefetchDork(session)
  transport.post({ kind: 'ready' })
  const place: CloudPlace | null = config.org
    ? {
        home: client,
        cloud: config.user && { cloudUrl: new URL(config.baseUrl).origin, user: { ...config.user, image: null } },
        cloudError: undefined,
        places: undefined,
        development: false,
        directCloud: false,
        missingSlug: null,
        org: config.org,
        personal: config.org.personal ? config.org : null,
        target: { kind: 'cloud', org: config.org },
        resolving: false,
        chooseOrg: () => {},
      }
    : null
  return { client, router, place, appearance: config.appearance }
}

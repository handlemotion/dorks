import { createRootRoute, createRoute, createRouter, Outlet, type RouterHistory } from '@tanstack/react-router'
import { PhoneDorks } from './PhoneThread'

const rootRoute = createRootRoute({
  component: () => (
    <main className="flex h-full min-h-0 flex-col overflow-hidden bg-background">
      <Outlet />
    </main>
  ),
})

const dorksRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/dorks',
  validateSearch: (s: Record<string, unknown>): { dork?: string } => (typeof s.dork === 'string' ? { dork: s.dork } : {}),
  component: function PhoneDorksRoute() {
    const { dork } = dorksRoute.useSearch()
    return <PhoneDorks selected={dork} />
  },
})

const fallbackRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '$',
  component: () => null,
})

const routeTree = rootRoute.addChildren([dorksRoute, fallbackRoute])

/** Minimal TanStack Router for the iPhone WebView thread: avoids bundling the desktop route tree, AppFrame and ConnectionGate. */
export function createPhoneRouter(history: RouterHistory) {
  return createRouter({
    routeTree,
    history,
    defaultPreload: false,
  })
}

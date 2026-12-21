import { createBrowserHistory, createHashHistory, createRouter, type RouterHistory } from '@tanstack/react-router'
import { routeTree } from './routeTree.gen'
import { formatWebPath, getActiveOrgSlug, isCleanWebRouting, observeWebUrl } from './lib/webRouting'

export function getRouter(history?: RouterHistory) {
  const cleanWeb = !history && isCleanWebRouting()
  return createRouter({
    routeTree,
    // Clean browser-history URLs (`dorks.build/<orgslug>/...`) on the hosted web app; hash routing in desktop, phone, and static/dev modes.
    history: history ?? (cleanWeb ? createBrowserHistory() : createHashHistory()),
    ...(cleanWeb
      ? {
          rewrite: {
            input: ({ url }) => {
              const { innerPath } = observeWebUrl(url.pathname)
              url.pathname = innerPath
              return url
            },
            output: ({ url }) => {
              url.pathname = formatWebPath(url.pathname, getActiveOrgSlug())
              return url
            },
          },
        }
      : {}),
    scrollRestoration: true,
    // The app scrolls inside the shell's main panel, not the window, and the layout keeps that element mounted across pages, so
    // reset it on navigation or the next page opens at the previous one's scroll offset.
    scrollToTopSelectors: ['.app-main'],
    defaultPreload: 'intent',
    // No route loaders (the client's stores own the data), so a preload only warms the code; never treat it as fresh data.
    defaultPreloadStaleTime: 0,
  })
}

declare module '@tanstack/react-router' {
  interface HistoryState {
    sessionsVisit?: number
  }

  interface Register {
    router: ReturnType<typeof getRouter>
  }
}

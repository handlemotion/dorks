import { StrictMode, useEffect, useState, type CSSProperties } from 'react'
import { createRoot } from 'react-dom/client'
import { DorksProvider } from '@dorks/client/react'
import { CloudPlaceContext } from './components/CloudPlace'
import { PhoneContext } from './phone/context'
import { connectPhone } from './phone/connect'
import { PhoneScrollEdges } from './phone/edges'
import { RouterProvider } from '@tanstack/react-router'
import { ThemeProvider } from 'next-themes'
import './geist.css'
import '@fontsource-variable/geist-mono'
import './styles.css'
import { Toaster } from '@dorks/ui/sonner'
import { ThemeSync } from './components/ThemeSync'
import { getRouter } from './router'
import { TooltipProvider } from '@dorks/ui/tooltip'
import { installDesktopLinkHandler } from './lib/desktop'
import { ContextMenuHost, installDesktopContextMenu } from './lib/contextMenu'
import { installInactiveFlag } from './lib/inactive'

// The page is solid: nothing shows through, and the desktop shell gives the window no native material.
// Sentry Local (docs/sentry-local.md): development only; a release build without VITE_SENTRY_SPOTLIGHT drops this and the SDK.
if (import.meta.env.DEV || import.meta.env.VITE_SENTRY_SPOTLIGHT) {
  void import('./lib/sentryLocal').then((m) => m.startSentryLocal(import.meta.env.VITE_SENTRY_SPOTLIGHT))
}

if (import.meta.env.MODE !== 'phone') {
  installDesktopLinkHandler()
  installDesktopContextMenu()
}
installInactiveFlag()

const phone = window.__DORKS_PHONE__ && connectPhone(window.__DORKS_PHONE__)
const app = <RouterProvider router={phone?.router ?? getRouter()} />

function Application() {
  const [appearance, setAppearance] = useState(phone?.appearance)
  useEffect(() => {
    if (!phone) return
    const update = (event: Event) => setAppearance((event as CustomEvent<'light' | 'dark'>).detail)
    window.addEventListener('phone-appearance', update)
    return () => window.removeEventListener('phone-appearance', update)
  }, [])
  return (
    <ThemeProvider attribute="class" defaultTheme={phone?.appearance ?? 'system'} forcedTheme={appearance} enableSystem disableTransitionOnChange>
      <ThemeSync appearance={appearance} />
      <Toaster position="bottom-right" closeButton style={{ '--width': '340px' } as CSSProperties} />
      <TooltipProvider delay={400}>
        {phone ? (
          <PhoneContext.Provider value>
            <CloudPlaceContext.Provider value={phone.place}>
              <DorksProvider client={phone.client}>{app}</DorksProvider>
              <PhoneScrollEdges />
            </CloudPlaceContext.Provider>
          </PhoneContext.Provider>
        ) : (
          app
        )}
        {import.meta.env.MODE !== 'phone' && <ContextMenuHost />}
      </TooltipProvider>
    </ThemeProvider>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Application />
  </StrictMode>,
)

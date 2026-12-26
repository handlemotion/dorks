import { StrictMode, useEffect, useState, type CSSProperties } from 'react'
import { createRoot } from 'react-dom/client'
import { DorksProvider } from '@dorks/client/react'
import { RouterProvider } from '@tanstack/react-router'
import { ThemeProvider } from 'next-themes'
import { Toaster } from '@dorks/ui/sonner'
import { TooltipProvider } from '@dorks/ui/tooltip'
import '../geist.css'
import '@fontsource-variable/geist-mono'
import '../styles.css'
import { CloudPlaceContext } from '../components/CloudPlace'
import { ThemeSync } from '../components/ThemeSync'
import { installInactiveFlag } from '../lib/inactive'
import { connectPhone } from './connect'
import { PhoneContext } from './context'
import { PhoneScrollEdges } from './edges'

installInactiveFlag()

const phone = window.__DORKS_PHONE__ && connectPhone(window.__DORKS_PHONE__)

function PhoneApplication() {
  const [appearance, setAppearance] = useState(phone?.appearance)
  useEffect(() => {
    if (!phone) return
    const update = (event: Event) => setAppearance((event as CustomEvent<'light' | 'dark'>).detail)
    window.addEventListener('phone-appearance', update)
    return () => window.removeEventListener('phone-appearance', update)
  }, [])
  if (!phone) return null
  return (
    <ThemeProvider attribute="class" defaultTheme={phone.appearance ?? 'system'} forcedTheme={appearance} enableSystem disableTransitionOnChange>
      <ThemeSync appearance={appearance} />
      <Toaster position="bottom-right" closeButton style={{ '--width': '340px' } as CSSProperties} />
      <TooltipProvider delay={400}>
        <PhoneContext.Provider value>
          <CloudPlaceContext.Provider value={phone.place}>
            <DorksProvider client={phone.client}>
              <RouterProvider router={phone.router} />
            </DorksProvider>
            <PhoneScrollEdges />
          </CloudPlaceContext.Provider>
        </PhoneContext.Provider>
      </TooltipProvider>
    </ThemeProvider>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <PhoneApplication />
  </StrictMode>,
)

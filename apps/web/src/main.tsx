import { StrictMode, type CSSProperties } from 'react'
import { createRoot } from 'react-dom/client'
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

// The page is opaque (--app), even when the desktop shell gives the window a native material: nothing shows through.
installDesktopLinkHandler()
installDesktopContextMenu()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {/* Follows the system appearance; `.dark` on <html> is what the shadcn tokens key off. */}
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
      <ThemeSync />
      {/* Every toast in the app: one stack, bottom right, light or dark with the theme (glass.css). */}
      <Toaster position="bottom-right" closeButton style={{ '--width': '340px' } as CSSProperties} />
      {/* Names of icon-only actions (components/Tip.tsx): after a short rest, then instant while moving between them. */}
      <TooltipProvider delay={400}>
        <RouterProvider router={getRouter()} />
        <ContextMenuHost />
      </TooltipProvider>
    </ThemeProvider>
  </StrictMode>,
)

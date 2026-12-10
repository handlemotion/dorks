import { useEffect } from 'react'
import { useNavigate, useRouter } from '@tanstack/react-router'
import { useSidebar } from '@dorks/ui/sidebar'
import { onMenuCommand } from '../lib/desktop'
import { openNewDork } from './NewDorkDialog'

/**
 * Carries out the Mac menu bar's items that act on the page (the shell's `menu.rs`): a new worker or dork, Settings, the sidebar, back
 * and forward, and the app's pages. Mounted in the app frame, so it runs wherever the sidebar does; nothing in a browser.
 */
export function MenuCommands() {
  const navigate = useNavigate()
  const router = useRouter()
  const { toggleSidebar } = useSidebar()
  useEffect(
    () =>
      onMenuCommand((command) => {
        switch (command) {
          // A fresh state on every visit lets a new session focus the composer again, as the sidebar's links do.
          case 'new-session':
            return void navigate({ to: '/dorks', search: {}, state: (prev) => ({ ...prev, visit: Date.now() }) })
          // New Dork (the id keeps its old name): the dialog that names and faces it.
          case 'new-nerd':
            return openNewDork()
          case 'settings':
            return void navigate({ to: '/settings' })
          case 'builds':
            return void navigate({ to: '/settings/builds' })
          case 'plugins':
            return void navigate({ to: '/settings/plugins' })
          case 'toggle-sidebar':
            return toggleSidebar()
          case 'back':
            return router.history.back()
          case 'forward':
            return router.history.forward()
        }
      }),
    [navigate, router, toggleSidebar],
  )
  return null
}

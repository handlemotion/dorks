import { useEffect } from 'react'
import { useTheme } from 'next-themes'
import { setWindowTheme } from '../lib/desktop'

/**
 * Publishes the theme the app is actually showing: `data-theme="light|dark"` on <html> (for anything that keys off it besides
 * `.dark`), and to the desktop shell so the window's title bar matches. Renders nothing.
 */
export function ThemeSync({ appearance }: { appearance?: 'light' | 'dark' }) {
  const { resolvedTheme, setTheme } = useTheme()
  useEffect(() => {
    if (appearance) setTheme(appearance)
  }, [appearance, setTheme])
  useEffect(() => {
    const theme = appearance ?? resolvedTheme
    if (theme !== 'light' && theme !== 'dark') return
    document.documentElement.dataset.theme = theme
    document.documentElement.style.colorScheme = theme
    setWindowTheme(theme)
  }, [appearance, resolvedTheme])
  return null
}

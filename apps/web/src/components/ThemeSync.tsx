import { useEffect } from 'react'
import { useTheme } from 'next-themes'
import { setWindowTheme } from '../lib/desktop'

/**
 * Publishes the resolved theme (`data-theme="light|dark"` and `color-scheme` on <html>, for anything that keys off it besides
 * `.dark`) and the chosen theme (`light | dark | system`) to the desktop shell so the window's title bar and `prefers-color-scheme`
 * follow the OS when set to System. Renders nothing.
 */
export function ThemeSync({ appearance }: { appearance?: 'light' | 'dark' }) {
  const { theme, resolvedTheme, setTheme } = useTheme()
  useEffect(() => {
    if (appearance) setTheme(appearance)
  }, [appearance, setTheme])
  useEffect(() => {
    const resolved = appearance ?? resolvedTheme
    if (resolved !== 'light' && resolved !== 'dark') return
    document.documentElement.dataset.theme = resolved
    document.documentElement.style.colorScheme = resolved
  }, [appearance, resolvedTheme])
  useEffect(() => {
    const windowTheme = appearance ?? theme
    if (windowTheme !== 'light' && windowTheme !== 'dark' && windowTheme !== 'system') return
    setWindowTheme(windowTheme)
  }, [appearance, theme])
  return null
}

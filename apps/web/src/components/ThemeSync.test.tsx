// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { ThemeProvider, useTheme } from 'next-themes'
import { ThemeSync } from './ThemeSync'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
const originalMatchMedia = window.matchMedia

function mockMatchMedia(initialDark: boolean) {
  let matches = initialDark
  const listeners = new Set<(e: MediaQueryListEvent) => void>()
  const mql = {
    get matches() {
      return matches
    },
    media: '(prefers-color-scheme: dark)',
    onchange: null,
    addListener: (fn: (e: MediaQueryListEvent) => void) => listeners.add(fn),
    removeListener: (fn: (e: MediaQueryListEvent) => void) => listeners.delete(fn),
    addEventListener: (_: string, fn: (e: MediaQueryListEvent) => void) => listeners.add(fn),
    removeEventListener: (_: string, fn: (e: MediaQueryListEvent) => void) => listeners.delete(fn),
    dispatchEvent: () => true,
  } as unknown as MediaQueryList
  window.matchMedia = vi.fn(() => mql)
  return {
    setDark(dark: boolean) {
      matches = dark
      act(() => {
        for (const fn of listeners) fn({ matches: dark, media: mql.media } as MediaQueryListEvent)
      })
    },
  }
}

function mockDesktopInvoke() {
  const invoke = vi.fn(() => Promise.resolve(undefined))
  window.__TAURI__ = {
    core: { invoke },
    event: { listen: vi.fn(() => Promise.resolve(() => {})) },
    menu: { Menu: { new: vi.fn() } },
  } as unknown as typeof window.__TAURI__
  return invoke
}

afterEach(() => {
  act(() => root?.unmount())
  root = undefined
  document.body.innerHTML = ''
  document.documentElement.className = ''
  delete document.documentElement.dataset.theme
  document.documentElement.style.colorScheme = ''
  localStorage.clear()
  delete window.__TAURI__
  window.matchMedia = originalMatchMedia
})

describe('ThemeSync', () => {
  it('sends "system" to the desktop shell and follows OS appearance changes', () => {
    const media = mockMatchMedia(true)
    const invoke = mockDesktopInvoke()

    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    act(() => {
      root!.render(
        <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
          <ThemeSync />
        </ThemeProvider>,
      )
    })

    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(document.documentElement.style.colorScheme).toBe('dark')
    expect(invoke).toHaveBeenCalledWith('set_window_theme', { theme: 'system' })
    expect(invoke).not.toHaveBeenCalledWith('set_window_theme', { theme: 'dark' })

    invoke.mockClear()
    media.setDark(false)

    expect(document.documentElement.dataset.theme).toBe('light')
    expect(document.documentElement.style.colorScheme).toBe('light')
    expect(invoke).not.toHaveBeenCalled()
  })

  it('sends explicit themes and returns to "system" when switched back', () => {
    mockMatchMedia(true)
    const invoke = mockDesktopInvoke()
    let setTheme!: (theme: string) => void

    function Capture() {
      setTheme = useTheme().setTheme
      return null
    }

    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    act(() => {
      root!.render(
        <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
          <ThemeSync />
          <Capture />
        </ThemeProvider>,
      )
    })

    expect(invoke).toHaveBeenLastCalledWith('set_window_theme', { theme: 'system' })

    act(() => setTheme('light'))
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(invoke).toHaveBeenLastCalledWith('set_window_theme', { theme: 'light' })

    act(() => setTheme('dark'))
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(invoke).toHaveBeenLastCalledWith('set_window_theme', { theme: 'dark' })

    act(() => setTheme('system'))
    expect(invoke).toHaveBeenLastCalledWith('set_window_theme', { theme: 'system' })
  })
})

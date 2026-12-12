// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@dorks/ui/dropdown-menu'
import { setBoundaryReporter } from '@dorks/ui/local-boundary'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
afterEach(() => {
  act(() => root?.unmount())
  root = undefined
  document.body.innerHTML = ''
})

function mount(menu: React.ReactNode) {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host, { onCaughtError: () => {}, onUncaughtError: () => {} })
  act(() =>
    root!.render(
      <main>
        <h1>The app</h1>
        {menu}
      </main>,
    ),
  )
}

function Boom(): never {
  throw new Error('menu broke')
}

describe('a menu that throws', () => {
  it('drops just the menu, reports it, and keeps the app up', () => {
    const report = vi.fn()
    setBoundaryReporter(report)
    mount(
      <DropdownMenu open>
        <DropdownMenuTrigger>Help</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>What's new</DropdownMenuItem>
          <Boom />
        </DropdownMenuContent>
      </DropdownMenu>,
    )
    expect(document.querySelector('h1')?.textContent).toBe('The app')
    expect(document.body.textContent).toContain('Help')
    expect(document.body.textContent).not.toContain("What's new")
    expect(report).toHaveBeenCalledTimes(1)
    expect(report.mock.calls[0]![0]).toMatchObject({ message: 'menu broke' })
    expect(report.mock.calls[0]![1]).toMatchObject({ name: 'menu' })
  })

  it("contains Base UI's own misuse error: a group label outside a group (error #31)", () => {
    const report = vi.fn()
    setBoundaryReporter(report)
    mount(
      <DropdownMenu open>
        <DropdownMenuTrigger>Help</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuLabel>Dorks 0.55.0</DropdownMenuLabel>
        </DropdownMenuContent>
      </DropdownMenu>,
    )
    expect(document.querySelector('h1')?.textContent).toBe('The app')
    expect(String(report.mock.calls[0]?.[0])).toMatch(/MenuGroupContext is missing/)
  })
})

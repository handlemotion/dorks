import { useEffect, useState, type RefObject } from 'react'
import { cn } from 'cn'

interface Entry {
  id: string
  title: string
}

/** The page's top-level sections (a section inside another one is part of it), as they are rendered now. */
function readSections(content: HTMLElement): { entries: Entry[]; elements: HTMLElement[] } {
  const elements = [...content.querySelectorAll<HTMLElement>('section[data-settings-section]')].filter((el) => !el.parentElement?.closest('[data-settings-section]'))
  return { entries: elements.map((el) => ({ id: el.id, title: el.dataset.settingsSection ?? '' })), elements }
}

const same = (a: Entry[], b: Entry[]) => a.length === b.length && a.every((e, i) => e.id === b[i]!.id && e.title === b[i]!.title)

/**
 * On this page: the settings page's sections, read from what it renders (so a section a workspace leaves out is left out here too),
 * with the one in view marked. A click scrolls to it at once. Shown beside the column on wide windows, only with three sections or more.
 */
export function SettingsToc({ content, scroller }: { content: RefObject<HTMLElement | null>; scroller: RefObject<HTMLElement | null> }) {
  const [entries, setEntries] = useState<Entry[]>([])
  const [active, setActive] = useState<string | null>(null)

  useEffect(() => {
    const root = content.current
    const scroll = scroller.current
    if (!root || !scroll) return
    let elements: HTMLElement[] = []
    const spy = () => {
      if (!elements.length) return setActive(null)
      // Scrolled to the very end, the last section is the one in view, however short it is.
      if (scroll.scrollTop > 0 && scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - 2) return setActive(elements.at(-1)!.id)
      const top = scroll.getBoundingClientRect().top + 96
      let current = elements[0]!
      for (const el of elements) if (el.getBoundingClientRect().top <= top) current = el
      setActive(current.id)
    }
    const read = () => {
      const next = readSections(root)
      elements = next.elements
      setEntries((prev) => (same(prev, next.entries) ? prev : next.entries))
      spy()
    }
    read()
    const observer = new MutationObserver(read)
    observer.observe(root, { childList: true, subtree: true })
    scroll.addEventListener('scroll', spy, { passive: true })
    return () => {
      observer.disconnect()
      scroll.removeEventListener('scroll', spy)
    }
  }, [content, scroller])

  if (entries.length < 3) return null
  return (
    <nav aria-label="On this page" className="flex flex-col gap-0.5">
      <div className="flex h-7 items-center px-2 text-xs text-muted-foreground">On this page</div>
      {entries.map((e) => (
        <a
          key={e.id}
          href={`#${e.id}`}
          aria-current={active === e.id ? 'location' : undefined}
          onClick={(ev) => {
            ev.preventDefault()
            document.getElementById(e.id)?.scrollIntoView({ block: 'start' })
          }}
          className={cn(
            'flex h-7 min-w-0 items-center truncate rounded-[6px] px-2 text-xs text-muted-foreground transition-colors hover:text-foreground',
            active === e.id && 'text-foreground transition-none',
          )}
        >
          <span className="truncate">{e.title}</span>
        </a>
      ))}
    </nav>
  )
}

import { createContext, useMemo } from 'react'
import { useStoredValue } from './storedOrder'

/**
 * The sidebar's own arrangement of dorks (docs/modes.md, "App"): sections the owner names, which section each dork sits in, and the
 * dorks pinned above them. Kept per browser and per org in localStorage, like the rows' order: the server has no notion of it yet.
 * A dork in no section is listed under Dorks; a pinned dork shows under Pinned and keeps its section for when it is unpinned.
 */
export type SidebarSection = { id: string; name: string }
export type SidebarLayout = { sections: SidebarSection[]; placed: Record<string, string>; pinned: string[] }

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

function parseLayout(raw: string | null): SidebarLayout {
  try {
    const v: unknown = raw ? JSON.parse(raw) : null
    if (!isRecord(v)) return { sections: [], placed: {}, pinned: [] }
    const sections = Array.isArray(v.sections) ? v.sections.filter((s): s is SidebarSection => isRecord(s) && typeof s.id === 'string' && typeof s.name === 'string') : []
    const ids = new Set(sections.map((s) => s.id))
    const placed = Object.fromEntries(Object.entries(isRecord(v.placed) ? v.placed : {}).filter((e): e is [string, string] => typeof e[1] === 'string' && ids.has(e[1])))
    const pinned = Array.isArray(v.pinned) ? v.pinned.filter((x): x is string => typeof x === 'string') : []
    return { sections, placed, pinned }
  } catch {
    return { sections: [], placed: {}, pinned: [] }
  }
}

const newId = () => Math.random().toString(36).slice(2, 10)

/** The arrangement stored under `storageKey`, with what the sidebar and a row's menu do to it. */
export function useSidebarLayout(storageKey: string) {
  const [layout, save] = useStoredValue(storageKey, parseLayout)
  return useMemo(() => {
    const without = (ids: string[], id: string) => ids.filter((x) => x !== id)
    return {
      layout,
      isPinned: (id: string) => layout.pinned.includes(id),
      /** Pinned dorks go to the end of Pinned. */
      pin: (id: string, on: boolean) => save({ ...layout, pinned: on ? [...without(layout.pinned, id), id] : without(layout.pinned, id) }),
      /** Into a section (null: back under Dorks). Moving a pinned dork unpins it, so it shows where it went. */
      move: (id: string, section: string | null) => {
        const placed = { ...layout.placed }
        if (section) placed[id] = section
        else delete placed[id]
        save({ ...layout, placed, pinned: without(layout.pinned, id) })
      },
      /** A new section at the end, with `dork` moved into it when given. */
      add: (name: string, dork?: string) => {
        const id = newId()
        const placed = dork ? { ...layout.placed, [dork]: id } : layout.placed
        save({ sections: [...layout.sections, { id, name }], placed, pinned: dork ? without(layout.pinned, dork) : layout.pinned })
        return id
      },
      rename: (id: string, name: string) => save({ ...layout, sections: layout.sections.map((s) => (s.id === id ? { ...s, name } : s)) }),
      /** Deleting a section puts its dorks back under Dorks; none is archived. */
      remove: (id: string) =>
        save({
          ...layout,
          sections: layout.sections.filter((s) => s.id !== id),
          placed: Object.fromEntries(Object.entries(layout.placed).filter(([, s]) => s !== id)),
        }),
    }
  }, [layout, save])
}

export type SidebarLayoutApi = ReturnType<typeof useSidebarLayout>

/** The sidebar's arrangement, for its rows' menus (which open in a portal). None outside the app sidebar. */
export const SidebarLayoutContext = createContext<SidebarLayoutApi | null>(null)

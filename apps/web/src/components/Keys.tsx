import { Kbd, KbdGroup } from '@dorks/ui/kbd'

/** Apple platforms write ⌘ ⇧ ⌥; the rest Ctrl, Shift, Alt (as `SEND_KEY` in Reply). */
const MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
const NAMES: Record<string, string> = { mod: MAC ? '⌘' : 'Ctrl', shift: MAC ? '⇧' : 'Shift', alt: MAC ? '⌥' : 'Alt' }
/** Mac writes ⌥⌘R and ⇧⌘E; elsewhere Ctrl comes first (Ctrl Alt R). */
const ORDER = MAC ? ['shift', 'alt', 'mod'] : ['mod', 'shift', 'alt']
const rank = (k: string) => (ORDER.includes(k) ? ORDER.indexOf(k) : ORDER.length)

/**
 * A keyboard shortcut as the platform writes it, one shadcn `Kbd` per key: `<Keys keys={['mod', 'shift', 'E']} />` is ⇧ ⌘ E on a
 * Mac and Ctrl Shift E elsewhere. Every shortcut the app prints goes through this (menus, tooltips), never a bare string.
 */
export function Keys({ keys, className }: { keys: string[]; className?: string }) {
  return (
    <KbdGroup className={className}>
      {[...keys]
        .sort((a, b) => rank(a) - rank(b))
        .map((k) => (
          <Kbd key={k}>{NAMES[k] ?? k}</Kbd>
        ))}
    </KbdGroup>
  )
}

/**
 * A tooltip's list of actions and their keys, one per line: the action's name on the left, its keys at the right edge. Its margins
 * even out the tooltip's padding (7px across, 3px down) to 8px on every side.
 */
export function KeyHints({ hints }: { hints: [label: string, keys: string[]][] }) {
  return (
    <span className="mx-px my-[5px] grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1">
      {hints.map(([label, keys]) => (
        <span key={label} className="contents">
          <span>{label}</span>
          <Keys keys={keys} className="justify-self-end" />
        </span>
      ))}
    </span>
  )
}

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

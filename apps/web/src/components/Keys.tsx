import type { ReactNode } from 'react'
import { ArrowBigUpIcon, CommandIcon, CornerDownLeftIcon, OptionIcon } from '@dorks/ui/icons'
import { Kbd, KbdGroup } from '@dorks/ui/kbd'

/** Apple platforms write ⌘; the rest Ctrl (as `SEND_KEY` in Reply). */
const MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
/**
 * A key as its icon where it has one (⌘ on a Mac, ⇧, ⌥ and ↵ everywhere), with its name for screen readers. Its own `size-3!` keeps
 * a host's icon size (a Button's 16px, a menu's 14px) from reaching it, so every glyph sits at the chip's 12px.
 */
const icon = (Icon: typeof CommandIcon, name: string) => (
  <>
    <Icon className="size-3!" />
    <span className="sr-only">{name}</span>
  </>
)
const NAMES: Record<string, ReactNode> = {
  mod: MAC ? icon(CommandIcon, 'Command') : 'Ctrl',
  ctrl: MAC ? '⌃' : 'Ctrl',
  shift: icon(ArrowBigUpIcon, 'Shift'),
  alt: icon(OptionIcon, MAC ? 'Option' : 'Alt'),
  Enter: icon(CornerDownLeftIcon, 'Enter'),
  '↵': icon(CornerDownLeftIcon, 'Enter'),
}
/** Mac writes ⌥⌘R and ⇧⌘E; elsewhere Ctrl comes first (Ctrl Alt R). */
const ORDER = MAC ? ['ctrl', 'shift', 'alt', 'mod'] : ['ctrl', 'mod', 'shift', 'alt']
const rank = (k: string) => (ORDER.includes(k) ? ORDER.indexOf(k) : ORDER.length)

/**
 * A keyboard shortcut as the platform writes it, one shadcn `Kbd` per key: `<Keys keys={['mod', 'shift', 'E']} />` is ⇧ ⌘ E on a
 * Mac and Ctrl ⇧ E elsewhere. Every shortcut the app prints goes through this (menus, tooltips), never a bare string.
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
 * turn the tooltip's padding (7px across, 3px down) into 4px around the key chips, the chips' own inset, and 8px before the name.
 */
export function KeyHints({ hints }: { hints: [label: string, keys: string[]][] }) {
  return (
    <span className="ms-px -me-[3px] my-px grid grid-cols-[1fr_auto] items-center gap-x-2.5 gap-y-1">
      {hints.map(([label, keys]) => (
        <span key={label} className="contents">
          <span>{label}</span>
          <Keys keys={keys} className="justify-self-end" />
        </span>
      ))}
    </span>
  )
}

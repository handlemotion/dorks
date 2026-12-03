import { cloneElement, type ReactElement, type ReactNode } from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@dorks/ui/tooltip'
import { usePhoneThread } from '../phone/context'

/**
 * The name of an icon-only action, shown on hover and focus. Every button that is only an icon gets one (the desktop shell's
 * webview never shows a native `title`). The child is the button itself: its props, ref and handlers stay its own.
 *
 * The phone's thread has no hover, so a tooltip there never opens, while each one still listens on the window: a long transcript
 * mounts hundreds. There the button keeps only the name, as its accessible label.
 */
export function Tip({ label, side = 'bottom', children }: { label: ReactNode; side?: 'top' | 'bottom' | 'left' | 'right'; children: ReactElement }) {
  if (usePhoneThread()) {
    const named = (children.props as { 'aria-label'?: string })['aria-label']
    return typeof label === 'string' && !named ? cloneElement(children as ReactElement<{ 'aria-label'?: string }>, { 'aria-label': label }) : children
  }
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent side={side}>{label}</TooltipContent>
    </Tooltip>
  )
}

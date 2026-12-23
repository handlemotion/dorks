import { MoreHorizontalIcon } from '@dorks/ui/icons'
import type { Dork } from '@dorks/client'
import { Button } from '@dorks/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@dorks/ui/dropdown-menu'
import { ChatHeaderMenuItems } from './ChatActions'
import { BAR_BUTTON } from './PreviewBrowser'
import { usePhoneThread } from '../phone/context'
import { Tip } from './Tip'

/** The chat's actions, at the start of the desktop header and the end of the phone header. */
export function ChatMenu({ dork, detailsOpen }: { dork: Dork; detailsOpen?: boolean }) {
  const phone = usePhoneThread()
  return (
    <DropdownMenu>
      <Tip label="Chat actions">
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" className={`${BAR_BUTTON} ${phone && detailsOpen ? 'lg:-mr-[2px]' : ''}`} aria-label="Chat actions" />}>
          {phone ? (
            <MoreHorizontalIcon />
          ) : (
            <span aria-hidden className="flex w-3.5 flex-col gap-1">
              <span className="h-px rounded-full bg-current" />
              <span className="h-px rounded-full bg-current" />
            </span>
          )}
        </DropdownMenuTrigger>
      </Tip>
      <DropdownMenuContent align={phone ? 'end' : 'start'} className="w-60">
        <ChatHeaderMenuItems dork={dork} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

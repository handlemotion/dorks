import { MoreHorizontalIcon } from 'lucide-react'
import type { Dork } from '@dorks/client'
import { Button } from '@dorks/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@dorks/ui/dropdown-menu'
import { ChatHeaderMenuItems } from './ChatActions'
import { BAR_BUTTON } from './PreviewBrowser'
import { Tip } from './Tip'

/** The chat's actions, behind a ••• on the right of its header (ChatActions). Who is in it is the people beside this menu (ChatPeople). */
export function ChatMenu({ dork, detailsOpen }: { dork: Dork; detailsOpen?: boolean }) {
  return (
    <DropdownMenu>
      <Tip label="Chat actions">
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" className={`${BAR_BUTTON} ${detailsOpen ? 'lg:-mr-[2px]' : ''}`} aria-label="Chat actions" />}>
          <MoreHorizontalIcon />
        </DropdownMenuTrigger>
      </Tip>
      <DropdownMenuContent align="end" className="w-60">
        <ChatHeaderMenuItems dork={dork} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

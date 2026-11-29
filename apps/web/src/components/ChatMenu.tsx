import { useState } from 'react'
import { MoreHorizontalIcon } from 'lucide-react'
import type { Dork } from '@dorks/client'
import { Button } from '@dorks/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@dorks/ui/dropdown-menu'
import { ChatActionSearch, ChatHeaderMenuItems } from './ChatActions'
import { BAR_BUTTON } from './PreviewBrowser'
import { Tip } from './Tip'

/**
 * The chat's actions, behind a ••• on the right of its header: a search field, the chat's actions and what the session is
 * (ChatActions). Who is in it is the people beside this menu (ChatPeople).
 */
export function ChatMenu({ dork, detailsOpen, messages, onShowDetails }: { dork: Dork; detailsOpen?: boolean; messages?: number; onShowDetails?: () => void }) {
  const [query, setQuery] = useState('')
  return (
    <DropdownMenu onOpenChange={(open) => !open && setQuery('')}>
      <Tip label="Chat actions">
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" className={`${BAR_BUTTON} ${detailsOpen ? 'lg:-mr-[2px]' : ''}`} aria-label="Chat actions" />}>
          <MoreHorizontalIcon />
        </DropdownMenuTrigger>
      </Tip>
      <DropdownMenuContent align="end" className="w-72">
        <ChatActionSearch value={query} onChange={setQuery} />
        <ChatHeaderMenuItems dork={dork} query={query} messages={messages} onShowDetails={onShowDetails} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

import { useState } from 'react'
import { MoreHorizontalIcon } from 'lucide-react'
import type { Dork } from '@dorks/client'
import { Button } from '@dorks/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@dorks/ui/dropdown-menu'
import { ChatActionItems, ChatActionSearch } from './ChatActions'
import { BAR_BUTTON } from './PreviewBrowser'
import { Tip } from './Tip'

/**
 * The chat's actions, behind a ••• on the right of its header: a search field, then the chat's actions (ChatActions), the same list
 * as its sidebar row's right-click menu. Who is in it is the people beside this menu (ChatPeople).
 */
export function ChatMenu({ dork, detailsOpen }: { dork: Dork; detailsOpen?: boolean }) {
  const [query, setQuery] = useState('')
  return (
    <DropdownMenu onOpenChange={(open) => !open && setQuery('')}>
      <Tip label="Chat actions">
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" className={`${BAR_BUTTON} ${detailsOpen ? 'lg:-mr-[2px]' : ''}`} aria-label="Chat actions" />}>
          <MoreHorizontalIcon />
        </DropdownMenuTrigger>
      </Tip>
      <DropdownMenuContent align="end" className="min-w-60">
        <ChatActionSearch value={query} onChange={setQuery} />
        <ChatActionItems dork={dork} link={() => window.location.href} query={query} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

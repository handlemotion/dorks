import type { ReactNode } from 'react'
import { ChevronRightIcon } from 'lucide-react'
import { useSidebar } from '@dorks/ui/sidebar'
import { usePhoneThread } from '../phone/context'
import { TITLEBAR_CONTROLS_END } from './WindowControls'

/**
 * The toolbar of a page in the app frame, one line (48px): the title (after its `parent` crumb on a nested page), then the page's actions,
 * with a bottom hairline or a material over a scrolling conversation. The sidebar toggle shows here only while the sidebar is hidden;
 * otherwise it lives in the sidebar's own header. `titleActions` sit right after the title.
 */
type HeaderProps = {
  title: ReactNode
  leading?: ReactNode
  parent?: ReactNode
  titleActions?: ReactNode
  actions?: ReactNode
  chatMaterial?: boolean
  showDivider?: boolean
}

export function PageHeader(props: HeaderProps) {
  const phone = usePhoneThread()
  return phone ? <Header {...props} /> : <DesktopHeader {...props} />
}

function DesktopHeader(props: HeaderProps) {
  const { open, isMobile } = useSidebar()
  return <Header {...props} roomForSidebar={!open || isMobile} />
}

function Header({ title, leading, parent, titleActions, actions, chatMaterial, showDivider = true, roomForSidebar }: HeaderProps & { roomForSidebar?: boolean }) {
  return (
    // While the sidebar is hidden, the floating title bar controls (AppFrame) sit over the header's start, so the title begins after them.
    <header
      data-tauri-drag-region
      className={`flex h-12 shrink-0 items-center gap-0.5 pr-3 ${leading ? 'pl-2' : 'pl-5'} ${chatMaterial ? 'chat-header-material' : showDivider ? 'border-b border-border' : ''}`}
      style={roomForSidebar ? { paddingLeft: TITLEBAR_CONTROLS_END } : undefined}
    >
      {leading && <div className="mr-1 flex shrink-0 items-center">{leading}</div>}
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <div className="flex min-w-0 items-center gap-1.5 text-sm">
          {parent && (
            <>
              <span className="shrink-0 text-muted-foreground">{parent}</span>
              <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            </>
          )}
          <h1 className="truncate text-sm font-normal!">{title}</h1>
        </div>
        {titleActions && <div className="-ml-1 flex shrink-0 items-center gap-0.5">{titleActions}</div>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-0.5">{actions}</div>}
    </header>
  )
}

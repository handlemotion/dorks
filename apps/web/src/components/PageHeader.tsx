import type { ReactNode } from 'react'
import { ChevronRightIcon } from 'lucide-react'
import { useSidebar } from '@dorks/ui/sidebar'
import { usePhoneThread } from '../phone/context'
import { TITLEBAR_CONTROLS_END } from './WindowControls'

/**
 * The toolbar of a page in the app frame, one line (48px): the title (after its `parent` crumb on a nested page), then the page's actions,
 * on the page's solid fill with no line under it. It stays above a transcript, which scrolls up
 * behind it (ThreadTopFade). The sidebar toggle shows here only while the sidebar is hidden; otherwise it lives in the
 * sidebar's own header. `titleActions` sit right after the title. The whole bar moves the window in the desktop app, except its controls.
 */
type HeaderProps = {
  title: ReactNode
  leading?: ReactNode
  parent?: ReactNode
  titleActions?: ReactNode
  actions?: ReactNode
  className?: string
}

export function PageHeader(props: HeaderProps) {
  const phone = usePhoneThread()
  return phone ? <Header {...props} /> : <DesktopHeader {...props} />
}

function DesktopHeader(props: HeaderProps) {
  const { open, isMobile } = useSidebar()
  return <Header {...props} roomForSidebar={!open || isMobile} />
}

function Header({ title, leading, parent, titleActions, actions, className = '', roomForSidebar }: HeaderProps & { roomForSidebar?: boolean }) {
  return (
    // While the sidebar is hidden, the floating title bar controls (AppFrame) sit over the header's start, so the title begins after them.
    <header
      data-tauri-drag-region="deep"
      className={`relative z-20 flex h-12 shrink-0 items-center gap-0.5 pr-3 ${leading ? 'pl-2' : 'pl-5'} ${className}`}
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
          {/* A title that is a control (a renamable name) keeps its overflow visible, so its hover border is not clipped. */}
          <h1 className={`${typeof title === 'string' ? 'truncate' : 'flex min-w-0'} text-sm font-normal!`}>{title}</h1>
        </div>
        {titleActions && <div className="-ml-1 flex shrink-0 items-center gap-0.5">{titleActions}</div>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-0.5">{actions}</div>}
    </header>
  )
}

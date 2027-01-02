import { useEffect, useState, type ReactNode } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { ArrowUpRightIcon, BookOpenIcon, BugIcon, ChartNoAxesColumnIcon, CircleHelpIcon, GlobeIcon, SettingsIcon, UserRoundIcon } from '@dorks/ui/icons'
import type { Usage } from '@dorks/client'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuLinkItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@dorks/ui/dropdown-menu'
import { CHANGELOG_URL, REPO_URL, type Release } from '@dorks/release'
import { RELEASES } from '@dorks/release/bundled'
import { cn } from '@dorks/ui/cn'
import { Keys } from './Keys'
import { Tip } from './Tip'
import { SIDEBAR_ICON_BUTTON, SIDEBAR_ROW } from './sidebarChrome'
import { fullestUsed, hasAnyUsage, UsageFooterButton, UsageSections } from './UsageMenu'

const DOCS_URL = `${REPO_URL}/tree/main/docs`
const ISSUES_URL = `${REPO_URL}/issues/new`
/** Releases listed under What's new before Full changelog. */
const RELEASES_SHOWN = 3

/**
 * The owner's picture, round (a person, where owners and organizations are 4px squares): their Dorks Cloud picture (`src`) when they
 * set one, else their GitHub avatar, else a person glyph.
 */
export function UserAvatar({ login, src, size = 16, className }: { login: string | null | undefined; src?: string | null; size?: 16 | 20 | 26 | 32 | 40; className?: string }) {
  const [failed, setFailed] = useState<string | null>(null)
  const box = cn('shrink-0 overflow-hidden rounded-full', className)
  if (src && failed !== src) return <img alt="" src={src} width={size} height={size} className={cn(box, 'object-cover')} style={{ width: size, height: size }} onError={() => setFailed(src)} />
  if (!login || failed === login) {
    return (
      <span aria-hidden style={{ width: size, height: size }} className={cn(box, 'grid place-items-center bg-foreground/10 text-muted-foreground')}>
        <UserRoundIcon style={{ width: size * 0.6, height: size * 0.6 }} />
      </span>
    )
  }
  return <img alt="" src={`https://github.com/${encodeURIComponent(login)}.png?size=${size * 2}`} width={size} height={size} className={box} onError={() => setFailed(login)} />
}

/** `⌘,` (Ctrl+, elsewhere) opens Settings from anywhere in the app, as in every Mac app. */
function useSettingsShortcut() {
  const navigate = useNavigate()
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== ',' || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return
      e.preventDefault()
      void navigate({ to: '/settings' })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [navigate])
}

/** A trailing icon in a menu row, muted (rows paint their icons in the foreground). */
const TRAILING = 'ms-auto text-muted-foreground!'

/** A sidebar row sized to its content, to sit several in one line. */
const FOOT_ROW = SIDEBAR_ROW.replace(' w-full', ' w-auto')

/**
 * The sidebar's foot, one row: `leading` (the account button: your picture, opening the org switcher's menu), `center` (the profiles)
 * and a ? at the end, which opens the help menu (upwards, from its right edge) with What's new (the latest releases on a timeline, then the
 * full changelog), Settings (`⌘,`, also in the account menu), Usage, Docs, Report a problem and the running version. Without a
 * `leading` (demos), a Settings row starts it.
 */
export function AccountMenu({
  version,
  usage,
  releases = RELEASES,
  leading,
  center,
}: {
  /** The middle of the row: the sidebar's profiles. */
  center?: ReactNode
  /** What starts the row: the app sidebar's org switcher. */
  leading?: ReactNode
  /** The running app's version (the desktop shell's), when known. */
  version?: string
  usage?: Usage
  releases?: Release[]
}) {
  useSettingsShortcut()
  const navigate = useNavigate()
  const used = usage && fullestUsed(usage)
  const shown = releases.slice(0, RELEASES_SHOWN)
  return (
    <div className="flex h-7 min-w-0 items-center gap-1">
      {leading}
      {!leading && (
        <Tip
          side="top"
          label={
            <>
              Settings <Keys keys={['mod', ',']} />
            </>
          }
        >
          <Link to="/settings" className={FOOT_ROW}>
            <SettingsIcon />
            Settings
          </Link>
        </Tip>
      )}
      {center ?? <span className="flex-1" />}
      <UsageFooterButton usage={usage} />
      <DropdownMenu modal={false}>
        <Tip side="top" label="Help">
          <DropdownMenuTrigger
            aria-label="What's new and help"
            className={cn(
              SIDEBAR_ICON_BUTTON,
              'flex shrink-0 cursor-pointer items-center justify-center outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
            )}
          >
            <CircleHelpIcon aria-hidden />
          </DropdownMenuTrigger>
        </Tip>
        <DropdownMenuContent side="top" align="end" sideOffset={6} className="w-80">
          {shown.length > 0 && (
            <>
              <DropdownMenuGroup aria-label="What's new">
                <DropdownMenuLabel className="min-h-6 pt-1">What's new</DropdownMenuLabel>
                {shown.map((r) => (
                  <DropdownMenuLinkItem key={r.version} href={r.url} target="_blank" rel="noreferrer" title={r.headline} className={cn(RELEASE_ROW, JOINED)}>
                    <Dot current={r.version === version} />
                    <span className="line-clamp-2 min-w-0 flex-1 text-pretty">{r.headline}</span>
                    <span className="shrink-0 text-xs leading-5 text-muted-foreground tabular-nums">{r.version}</span>
                  </DropdownMenuLinkItem>
                ))}
                <DropdownMenuLinkItem href={CHANGELOG_URL} target="_blank" rel="noreferrer">
                  <Dot />
                  Full changelog
                  <GlobeIcon className={TRAILING} />
                </DropdownMenuLinkItem>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
            </>
          )}
          <DropdownMenuGroup>
            <DropdownMenuItem onClick={() => void navigate({ to: '/settings' })}>
              <SettingsIcon />
              Settings
              <Keys keys={['mod', ',']} className="ms-auto" />
            </DropdownMenuItem>
            {usage && hasAnyUsage(usage) && (
              <DropdownMenuSub>
                <DropdownMenuSubTrigger className="[&>svg:last-child]:-ml-1">
                  <ChartNoAxesColumnIcon />
                  Usage
                  {used !== undefined && <span className="ms-auto text-xs text-muted-foreground tabular-nums">{Math.round((1 - used) * 100)}% left</span>}
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="w-[376px] gap-0 p-0 text-sm">
                  <UsageSections usage={usage} />
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            )}
            <DropdownMenuLinkItem href={DOCS_URL} target="_blank" rel="noreferrer">
              <BookOpenIcon />
              Docs
              <ArrowUpRightIcon className={TRAILING} />
            </DropdownMenuLinkItem>
            <DropdownMenuLinkItem href={ISSUES_URL} target="_blank" rel="noreferrer">
              <BugIcon />
              Report a problem
              <ArrowUpRightIcon className={TRAILING} />
            </DropdownMenuLinkItem>
          </DropdownMenuGroup>
          {version && (
            <>
              <DropdownMenuSeparator />
              {/* A label is Base UI's Menu.GroupLabel: outside a group it throws (Base UI error #31). */}
              <DropdownMenuGroup>
                <DropdownMenuLabel className="min-h-6 tabular-nums">Dorks {version}</DropdownMenuLabel>
              </DropdownMenuGroup>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

/**
 * A release's row: its title on up to two lines (titles are kept short, docs/releasing.md), so the row grows from the menu's 30px to
 * fit them, with the dot and the version on the first line.
 */
const RELEASE_ROW = 'h-auto items-start py-[5px] whitespace-normal'

/**
 * The timeline's line: from under this row's dot to above the next one's, in the 14px icon column (8px padding + 7px). The dot is
 * centred on the first line (5px padding + 10px), so the line starts 5px under it (20px) and ends 5px above the next row's dot, past
 * this row's bottom and the 2px gap (-(2 + 15 - 5) = -12px).
 */
const JOINED = 'after:pointer-events-none after:absolute after:top-5 after:-bottom-3 after:left-[14.5px] after:w-px after:bg-border'

/** A release's dot on the timeline: hollow, filled in the brand blue for the version running now. */
function Dot({ current }: { current?: boolean }) {
  return (
    <span aria-hidden className="flex h-5 w-3.5 shrink-0 items-center justify-center">
      <span className={cn('size-[7px] rounded-full border', current ? 'border-brand bg-brand' : 'border-muted-foreground/70')} />
    </span>
  )
}

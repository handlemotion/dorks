import type { ReactNode } from 'react'
import { CircleUserIcon, CopyIcon, CreditCardIcon, LaptopIcon, MessagesSquareIcon, PlugIcon, ServerIcon, SlidersHorizontalIcon, UsersIcon } from 'lucide-react'
import type { Settings } from '@dorks/client'
import { useCloudPlace } from '../CloudPlace'
import { GeneralPage } from './GeneralPage'
import { ComputerPage } from './ComputerPage'
import { CloudPage } from './CloudPage'
import { VerificationPage } from './VerificationPage'
import { TeamPage } from './TeamPage'
import { BillingPage } from './BillingPage'
import { ConnectionsPage } from './ConnectionsPage'
import { SessionsPage } from './OrganizationPages'
import { MachinePage } from './MachinePage'

// Every settings page, by the group it sits in in the settings sidebar. Personal: how the app looks and your Dorks Cloud account.
// Workspace: the organization you work in now, what it connects to, how its sessions run, and (on this computer only) local access
// and the phone. A page is several titled sections, listed in its table of contents; a section a workspace has no use for is left out
// (Boat and the base snapshot without sandboxes, the GitHub app's installations outside the cloud), and a page that cannot work there is not listed at all.

export const SETTINGS_PAGES = ['general', 'account', 'organization', 'billing', 'connections', 'sessions', 'machine', 'computer', 'verification'] as const
export type SettingsPageId = (typeof SETTINGS_PAGES)[number]

/** The pages settings had before they were merged, for links and deep links that still name them. */
const MOVED: Record<string, SettingsPageId> = {
  setup: 'general',
  appearance: 'general',
  cloud: 'account',
  plan: 'billing',
  agents: 'connections',
  github: 'connections',
  boat: 'connections',
  sentry: 'connections',
  snapshot: 'machine',
  variables: 'machine',
  phone: 'computer',
  twin: 'verification',
}

export const isSettingsPage = (page: string): page is SettingsPageId => (SETTINGS_PAGES as readonly string[]).includes(page)

/** A page id, or the page an old id moved to; null for neither. */
export const resolveSettingsPage = (page: string): SettingsPageId | null => (isSettingsPage(page) ? page : (MOVED[page] ?? null))

/** Where the app is working: the development server or a hosted organization. */
export type SettingsWhere = 'home' | 'cloud'

export function useSettingsWhere(): SettingsWhere {
  const place = useCloudPlace()
  return place && !place.development ? 'cloud' : place?.target.kind === 'cloud' ? 'cloud' : 'home'
}

export interface SettingsPageDef {
  id: SettingsPageId
  title: string
  icon: ReactNode
  group: 'personal' | 'workspace'
  body: (settings: Settings) => ReactNode
  /** Where it can work; listed everywhere when left out. */
  where?: SettingsWhere[]
  /** Also listed in the Mac app, whatever org it shows: the page is about this computer, which the app's own server runs on. */
  desktop?: true
}

export const PAGES: SettingsPageDef[] = [
  { id: 'general', title: 'General', icon: <SlidersHorizontalIcon />, group: 'personal', body: (s) => <GeneralPage settings={s} /> },
  { id: 'account', title: 'Account', icon: <CircleUserIcon />, group: 'personal', body: () => <CloudPage /> },
  { id: 'organization', title: 'Organization', icon: <UsersIcon />, group: 'workspace', body: () => <TeamPage /> },
  // The plan of the org you work in now, and its subscription: Dorks Cloud's, so the same wherever the app is.
  { id: 'billing', title: 'Billing', icon: <CreditCardIcon />, group: 'workspace', body: () => <BillingPage /> },
  { id: 'connections', title: 'Connections', icon: <PlugIcon />, group: 'workspace', body: (s) => <ConnectionsPage settings={s} /> },
  { id: 'sessions', title: 'Sessions', icon: <MessagesSquareIcon />, group: 'workspace', body: (s) => <SessionsPage settings={s} /> },
  // What the machine every session runs on holds: shared variables and the base snapshot.
  { id: 'machine', title: 'Machine', icon: <ServerIcon />, group: 'workspace', body: (s) => <MachinePage settings={s} /> },
  // Local access is this computer's server's: listed in the Mac app and on a development server, never in a browser on an org.
  { id: 'computer', title: 'This computer', icon: <LaptopIcon />, group: 'workspace', body: () => <ComputerPage />, where: ['home'], desktop: true },
  // The Verification runs on Dorks Cloud's Worker, for a team it runs.
  { id: 'verification', title: 'Verification', icon: <CopyIcon />, group: 'workspace', body: () => <VerificationPage />, where: ['cloud'] },
]

/** Whether the app runs in the Mac app, whose own server is this computer. */
export function useDesktopApp(): boolean {
  const place = useCloudPlace()
  return !!place && !place.development
}

/** Whether a page is listed where the app is working. */
export const pageShows = (page: SettingsPageDef, where: SettingsWhere, desktop: boolean) => !page.where || page.where.includes(where) || (desktop && !!page.desktop)

export const findSettingsPage = (id: SettingsPageId): SettingsPageDef => PAGES.find((p) => p.id === id) ?? PAGES[0]!

let lastPage: SettingsPageId = 'general'

/** The page settings opened on last, so /settings reopens it. */
export const rememberSettingsPage = (page: SettingsPageId) => void (lastPage = page)
export const lastSettingsPage = () => lastPage

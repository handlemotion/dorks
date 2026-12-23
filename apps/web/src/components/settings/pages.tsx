import type { ReactNode } from 'react'
import { BrainCircuitIcon, CircleUserIcon, CopyIcon, CreditCardIcon, LaptopIcon, MessagesSquareIcon, PlugIcon, ServerIcon, SlidersHorizontalIcon, UsersIcon, VaultIcon } from '@dorks/ui/icons'
import type { Settings } from '@dorks/client'
import { useCloudPlace } from '../CloudPlace'
import type { SettingsPageId } from './pageIds'
import { GeneralPage } from './GeneralPage'
import { ComputerPage } from './ComputerPage'
import { CloudPage } from './CloudPage'
import { VerificationPage } from './VerificationPage'
import { TeamPage } from './TeamPage'
import { BillingPage } from './BillingPage'
import { ConnectionsPage } from './ConnectionsPage'
import { SessionsPage } from './OrganizationPages'
import { MachinePage } from './MachinePage'
import { VaultPage } from './VaultPage'
import { ModelsPage } from './ModelsPage'

export { SETTINGS_PAGES, isSettingsPage, lastSettingsPage, rememberSettingsPage, resolveSettingsPage, type SettingsPageId } from './pageIds'

// Every settings page, by the group it sits in in the settings sidebar. Personal: how the app looks and your Dorks Cloud account.
// Workspace: the organization you work in now, what it connects to, how its sessions run, and this computer's local access. A page
// is several titled sections, listed in its table of contents; a section a workspace has no use for is left out, and a page that
// cannot work there is not listed at all.

/** Where the app is working: a hosted organization (with or without local companion), or only the companion. */
export type SettingsWhere = 'home' | 'cloud' | 'web'

export function useSettingsWhere(): SettingsWhere {
  const place = useCloudPlace()
  if (place?.directCloud) return 'web'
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
}

export const PAGES: SettingsPageDef[] = [
  { id: 'general', title: 'General', icon: <SlidersHorizontalIcon />, group: 'personal', body: (s) => <GeneralPage settings={s} /> },
  { id: 'account', title: 'Account', icon: <CircleUserIcon />, group: 'personal', body: () => <CloudPage /> },
  // Your model roster (docs/roster.md): which models your dorks run on and pick for their workers. Yours, read on Dorks Cloud's Worker.
  { id: 'models', title: 'Models', icon: <BrainCircuitIcon />, group: 'personal', body: () => <ModelsPage />, where: ['cloud', 'web'] },
  { id: 'organization', title: 'Organization', icon: <UsersIcon />, group: 'workspace', body: () => <TeamPage /> },
  // The plan of the org you work in now, and its subscription: Dorks Cloud's, so the same wherever the app is.
  { id: 'billing', title: 'Billing', icon: <CreditCardIcon />, group: 'workspace', body: () => <BillingPage /> },
  { id: 'connections', title: 'Connections', icon: <PlugIcon />, group: 'workspace', body: (s) => <ConnectionsPage settings={s} /> },
  // The team's and your own logins, keys and cards (docs/vault.md): on Dorks Cloud's Worker, like the sessions that use them.
  { id: 'vault', title: 'Vault', icon: <VaultIcon />, group: 'workspace', body: () => <VaultPage />, where: ['cloud', 'web'] },
  { id: 'sessions', title: 'Workers', icon: <MessagesSquareIcon />, group: 'workspace', body: (s) => <SessionsPage settings={s} /> },
  // What the machine every session runs on holds: shared variables and the base snapshot.
  { id: 'machine', title: 'Machine', icon: <ServerIcon />, group: 'workspace', body: (s) => <MachinePage settings={s} /> },
  // Local access is this computer's: the companion the app runs with answers it, whatever org the app shows. Hidden in browser-only mode.
  { id: 'computer', title: 'This computer', icon: <LaptopIcon />, group: 'workspace', body: () => <ComputerPage />, where: ['home', 'cloud'] },
  // The Verification runs on Dorks Cloud's Worker, for a team it runs.
  { id: 'verification', title: 'Verification', icon: <CopyIcon />, group: 'workspace', body: () => <VerificationPage />, where: ['cloud', 'web'] },
]

/** Whether a page is listed where the app is working. */
export const pageShows = (page: SettingsPageDef, where: SettingsWhere) => !page.where || page.where.includes(where)

export const findSettingsPage = (id: SettingsPageId): SettingsPageDef => PAGES.find((p) => p.id === id) ?? PAGES[0]!

// The settings pages' ids, apart from the pages themselves: the routes' redirects (before they load) need only these, so the pages
// stay in their own lazily loaded route chunk.

export const SETTINGS_PAGES = ['general', 'models', 'organization', 'billing', 'connections', 'workers', 'vault', 'verification'] as const
export type SettingsPageId = (typeof SETTINGS_PAGES)[number]

/** The pages settings had before they were merged, for links and deep links that still name them. */
const MOVED: Record<string, SettingsPageId> = {
  setup: 'general',
  appearance: 'general',
  account: 'general',
  cloud: 'general',
  computer: 'general',
  phone: 'general',
  plan: 'billing',
  agents: 'connections',
  github: 'connections',
  boat: 'connections',
  sentry: 'connections',
  sessions: 'workers',
  machine: 'workers',
  snapshot: 'workers',
  variables: 'workers',
  twin: 'verification',
}

export const isSettingsPage = (page: string): page is SettingsPageId => (SETTINGS_PAGES as readonly string[]).includes(page)

/** A page id, or the page an old id moved to; null for neither. */
export const resolveSettingsPage = (page: string): SettingsPageId | null => (isSettingsPage(page) ? page : (MOVED[page] ?? null))

let lastPage: SettingsPageId = 'general'

/** The page settings opened on last, so /settings reopens it. */
export const rememberSettingsPage = (page: SettingsPageId) => void (lastPage = page)
export const lastSettingsPage = () => lastPage

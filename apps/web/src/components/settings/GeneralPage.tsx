import { Link } from '@tanstack/react-router'
import { CircleCheckIcon, CircleIcon } from '@dorks/ui/icons'
import { useTheme } from 'next-themes'
import type { Settings } from '@dorks/client'
import { errorMessage, useDorksClient, useMemberSettings } from '@dorks/client/react'
import { toast } from 'sonner'
import { Button } from '@dorks/ui/button'
import { lazyIsland } from '../../effect/lazyIsland'
import type { Theme } from '../../effect/settings/AppearancePage'
import { STEPS, stepDone, type StepId } from '../../lib/onboarding'
import { SettingsGroup, SettingsRow, SettingsSection, SettingsSections, SettingsSelectRow, SettingsLoading } from './kit'
import type { SettingsPageId } from './pages'

// Settings › General: what is left to set up (only while something is), how the member's dorks treat finished workers, and how the app
// looks.

const THEMES: readonly Theme[] = ['system', 'light', 'dark']

const AppearanceIsland = lazyIsland(() => import('../../effect/islands').then((m) => m.AppearancePageIsland), <SettingsLoading rows={1} />)

/** Appearance is drawn by Effect UI (effect/settings/AppearancePage.ts); React keeps the theme (next-themes) and hands it over. */
function Appearance() {
  const { theme, setTheme } = useTheme()
  const current = THEMES.find((t) => t === theme) ?? 'system'
  return <AppearanceIsland props={{ theme: current }} onEvent={(event) => setTheme(event.theme)} />
}

/** Where each setup step is set: its page and section. GitHub is the Dorks Agents app, on the Organization page. */
const WHERE: Record<StepId, { page: SettingsPageId; hash?: string }> = {
  boat: { page: 'machine' },
  agents: { page: 'connections' },
  github: { page: 'organization', hash: 'github-installations' },
  snapshot: { page: 'machine', hash: 'base-snapshot' },
}

export function GeneralPage({ settings }: { settings: Settings }) {
  return (
    <SettingsSections>
      <Setup settings={settings} />
      <Dorks />
      <Appearance />
    </SettingsSections>
  )
}

/** How long a settled worker with nothing open waits before its dork marks it done; one whose PRs all merged or closed goes at once. */
const AUTO_RESOLVE = [
  { value: '6', label: 'After 6 hours' },
  { value: '12', label: 'After 12 hours' },
  { value: '24', label: 'After 1 day' },
  { value: '48', label: 'After 2 days' },
  { value: '168', label: 'After 1 week' },
  { value: '0', label: 'Never' },
] as const

/**
 * The member's dorks, all of them at once (docs/crew.md, "Finished workers"): when a dork marks a quiet worker done, so it leaves the
 * sidebar for the dork's Done group. One setting for the member, not one per dork. Shown where the server keeps it (Dorks Cloud).
 */
function Dorks() {
  const member = useMemberSettings()
  const { actions } = useDorksClient()
  if (!member) return null
  const value = String(member.autoResolveHours)
  const options = AUTO_RESOLVE.some((o) => o.value === value) ? AUTO_RESOLVE : [...AUTO_RESOLVE, { value, label: `After ${value} hours` }]
  return (
    <SettingsSection title="Dorks" /* settings-kit: allow: the owner asked for this member-wide dork setting in General, under its own heading */>
      <SettingsGroup label="dorks">
        <SettingsSelectRow
          label="Mark done when idle"
          description="For all your dorks. Workers whose pull requests merged or closed are done at once."
          value={value}
          options={options}
          onValueChange={(v) => void actions.setAutoResolve(Number(v)).catch((e: unknown) => toast.error('Could not change when workers are done', { description: errorMessage(e) }))}
        />
      </SettingsGroup>
    </SettingsSection>
  )
}

/** The steps this workspace needs, while one is left. */
function Setup({ settings }: { settings: Settings }) {
  const done = stepDone(settings)
  if (STEPS.every((s) => done[s.id])) return null
  return (
    <SettingsSection title="Setup">
      <SettingsGroup label="setup checklist">
        {STEPS.map((s) => (
          <SettingsRow
            key={s.id}
            icon={done[s.id] ? DoneIcon : TodoIcon}
            label={<span data-testid={`check-${s.id}`}>{s.title}</span>}
            control={
              done[s.id] ? (
                <span className="text-sm text-muted-foreground">Done</span>
              ) : (
                <Button size="sm" variant="outline" nativeButton={false} render={<Link to="/settings/$page" params={{ page: WHERE[s.id].page }} hash={WHERE[s.id].hash} replace />}>
                  Set up
                </Button>
              )
            }
          />
        ))}
      </SettingsGroup>
    </SettingsSection>
  )
}

function DoneIcon({ className }: { className?: string }) {
  return <CircleCheckIcon aria-label="done" className={`${className ?? ''} text-emerald-600 dark:text-emerald-400`} />
}

function TodoIcon({ className }: { className?: string }) {
  return <CircleIcon aria-label="not done" className={className} />
}

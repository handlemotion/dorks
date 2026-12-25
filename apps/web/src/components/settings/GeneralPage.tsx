import { useNavigate } from '@tanstack/react-router'
import { CircleCheckFilledIcon, CircleIcon } from '@dorks/ui/icons'
import { useTheme } from 'next-themes'
import type { Settings } from '@dorks/client'
import { errorMessage, useDorksClient, useMemberSettings } from '@dorks/client/react'
import { toast } from 'sonner'
import { STEPS, stepDone, type StepId } from '../../lib/onboarding'
import { AccountExtras, AccountProfile } from './CloudPage'
import { LocalAccessSection } from './ComputerPage'
import { SettingsActionRow, SettingsGroup, SettingsSection, SettingsSections, SettingsSelectRow, SettingsThemeRow, type ThemeChoice } from './kit'
import { useSettingsWhere, type SettingsPageId } from './pages'

// Settings › General: account profile, setup checklist while any step remains, preferences, this computer's local access (on desktop),
// invitations, and signed-in devices.

const THEMES: readonly ThemeChoice[] = ['system', 'light', 'dark']

/** Where each setup step is set: its page and section. GitHub is the Dorks Agents app, on the Organization page. */
const WHERE: Record<StepId, { page: SettingsPageId; hash?: string }> = {
  boat: { page: 'workers' },
  agents: { page: 'connections' },
  github: { page: 'organization', hash: 'github-installations' },
  snapshot: { page: 'workers', hash: 'base-snapshot' },
}

export function GeneralPage({ settings }: { settings: Settings }) {
  const where = useSettingsWhere()
  return (
    <SettingsSections>
      <AccountProfile />
      <Setup settings={settings} />
      <Preferences />
      {where !== 'web' && <LocalAccessSection />}
      <AccountExtras />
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

/** Everyday preferences grouped into one calm SettingsKit island: worker auto-resolve (when on Dorks Cloud) and app color scheme. */
function Preferences() {
  const member = useMemberSettings()
  const { actions } = useDorksClient()
  const { theme, setTheme } = useTheme()
  const currentTheme = THEMES.find((t) => t === theme) ?? 'system'
  const autoValue = member ? String(member.autoResolveHours) : null
  const autoOptions = autoValue && !AUTO_RESOLVE.some((o) => o.value === autoValue) ? [...AUTO_RESOLVE, { value: autoValue, label: `After ${autoValue} hours` }] : AUTO_RESOLVE
  return (
    <SettingsSection title="Preferences" /* settings-kit: allow: holds Theme and, on Dorks Cloud, auto-resolve */>
      <SettingsGroup label="preferences">
        {member && autoValue !== null && (
          <SettingsSelectRow
            label="Mark done when idle"
            description="Workers with merged or closed PRs finish at once"
            value={autoValue}
            options={autoOptions}
            onValueChange={(v) => void actions.setAutoResolve(Number(v)).catch((e: unknown) => toast.error('Could not change when workers are done', { description: errorMessage(e) }))}
          />
        )}
        <SettingsThemeRow value={currentTheme} onValueChange={setTheme} />
      </SettingsGroup>
    </SettingsSection>
  )
}

/** The steps this workspace needs, while one is left. */
function Setup({ settings }: { settings: Settings }) {
  const navigate = useNavigate()
  const done = stepDone(settings)
  if (STEPS.every((s) => done[s.id])) return null
  return (
    <SettingsSection title="Setup">
      <SettingsGroup label="setup checklist">
        {STEPS.map((s) => (
          <SettingsActionRow
            key={s.id}
            icon={done[s.id] ? DoneIcon : TodoIcon}
            status={done[s.id] ? 'connected' : 'idle'}
            statusLabel={done[s.id] ? 'Done' : 'Not set up'}
            label={<span data-testid={`check-${s.id}`}>{s.title}</span>}
            description={done[s.id] ? 'Completed' : 'Required to run workers'}
            actionLabel={done[s.id] ? undefined : 'Set up'}
            onAction={done[s.id] ? undefined : () => void navigate({ to: '/settings/$page', params: { page: WHERE[s.id].page }, hash: WHERE[s.id].hash, replace: true })}
            trailing={done[s.id] ? <span className="text-sm text-muted-foreground">Done</span> : undefined}
          />
        ))}
      </SettingsGroup>
    </SettingsSection>
  )
}

function DoneIcon({ className }: { className?: string }) {
  return <CircleCheckFilledIcon aria-label="done" className={`${className ?? ''} text-emerald-600 dark:text-emerald-400`} />
}

function TodoIcon({ className }: { className?: string }) {
  return <CircleIcon aria-label="not done" className={className} />
}

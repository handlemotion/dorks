import { Link } from '@tanstack/react-router'
import { CircleCheckIcon, CircleIcon } from 'lucide-react'
import { useTheme } from 'next-themes'
import type { Settings } from '@dorks/client'
import { Button } from '@dorks/ui/button'
import { lazyIsland } from '../../effect/lazyIsland'
import type { Theme } from '../../effect/settings/AppearancePage'
import { STEPS, stepDone, type StepId } from '../../lib/onboarding'
import { SettingsGroup, SettingsRow, SettingsSection, SettingsSections, SettingsSkeleton } from './kit'
import type { SettingsPageId } from './pages'

// Settings › General: what is left to set up (only while something is), and how the app looks.

const THEMES: readonly Theme[] = ['system', 'light', 'dark']

const AppearanceIsland = lazyIsland(() => import('../../effect/islands').then((m) => m.AppearancePageIsland), <SettingsSkeleton rows={1} />)

/** Appearance is drawn by Effect UI (effect/settings/AppearancePage.ts); React keeps the theme (next-themes) and hands it over. */
function Appearance() {
  const { theme, setTheme } = useTheme()
  const current = THEMES.find((t) => t === theme) ?? 'system'
  return <AppearanceIsland props={{ theme: current }} onEvent={(event) => setTheme(event.theme)} />
}

/** Where each setup step is set: its page and section. GitHub is the Dorks Agents app, on the Organization page. */
const WHERE: Record<StepId, { page: SettingsPageId; hash: string }> = {
  boat: { page: 'connections', hash: 'boat' },
  agents: { page: 'connections', hash: 'ai-accounts' },
  github: { page: 'organization', hash: 'github-installations' },
  snapshot: { page: 'machine', hash: 'base-snapshot' },
}

export function GeneralPage({ settings }: { settings: Settings }) {
  return (
    <SettingsSections>
      <Setup settings={settings} />
      <Appearance />
    </SettingsSections>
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

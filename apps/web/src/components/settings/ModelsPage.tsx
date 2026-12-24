import { useEffect, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { ROSTER_CATALOG, ROSTER_RUNTIME_INFO, ROSTER_RUNTIMES, type RosterRuntime, type RosterView } from '@dorks/shared/roster'
import { useDorksClient, useStoreValue } from '@dorks/client/react'
import { LOGOS, Logo } from '@dorks/ui/logo'
import { usePending } from '../../lib/pending'
import { SettingsTextEditor } from './kit/fields'
import { SettingsActionRow, SettingsButtonRow, SettingsGroup, SettingsLoadError, SettingsLoading, SettingsSection, SettingsSections, useSettingsForm } from './kit'

// Settings › Models (docs/roster.md): the subscriptions the member's dorks can run models on, and the guide they pick by, in the
// member's own words.

const RUNTIME_LOGO: Record<RosterRuntime, keyof typeof LOGOS> = {
  claude: 'claude',
  codex: 'codex',
  antigravity: 'antigravity',
}

export function ModelsPage() {
  const client = useDorksClient()
  const view = useStoreValue(client.roster())
  if (view.data === undefined) return view.status === 'error' ? <SettingsLoadError what="your model guide" /> : <SettingsLoading rows={4} />
  return <Models view={view.data} />
}

function Models({ view }: { view: RosterView }) {
  const { actions } = useDorksClient()
  const { run, pending } = usePending()
  const navigate = useNavigate()
  const stored = view.roster.guide
  const [guide, setGuide] = useState(stored)
  useEffect(() => setGuide(stored), [stored])
  useSettingsForm('model-guide', {
    dirty: guide !== stored,
    save: () => actions.saveRoster({ guide, source: 'custom' }),
    reset: () => setGuide(stored),
  })
  return (
    <SettingsSections>
      <SettingsSection title="Subscriptions" description="Your dorks pick only from models you can run.">
        <SettingsGroup label="subscriptions">
          {ROSTER_RUNTIMES.map((r) => {
            const names = ROSTER_CATALOG.filter((c) => c.runtime === r)
              .map((c) => c.name)
              .join(', ')
            const connected = view.connected[r]
            return (
              <SettingsActionRow
                key={r}
                icon={<Logo {...LOGOS[RUNTIME_LOGO[r]]} />}
                status={connected ? 'connected' : 'idle'}
                statusLabel={connected ? 'Connected' : 'Not connected'}
                label={ROSTER_RUNTIME_INFO[r].via}
                description={names}
                actionLabel={connected ? undefined : 'Connect'}
                onAction={connected ? undefined : () => void navigate({ to: '/settings/$page', params: { page: 'connections' } })}
                trailing={connected ? <span className="text-sm text-muted-foreground">Connected</span> : undefined}
              />
            )
          })}
        </SettingsGroup>
      </SettingsSection>

      <SettingsSection title="Guide" description="Which models your dorks use for what, in your words. Rules you write here are kept.">
        <SettingsGroup label="guide">
          <SettingsTextEditor
            aria-label="Model guide"
            rows={8}
            placeholder="Opus for code, Fable for polish, Astra for review, no max reasoning."
            value={guide}
            onChange={(e) => setGuide(e.target.value)}
          />
          {view.roster.source === 'custom' && (
            <SettingsButtonRow label="Default guide" description="Restore Dorks' built-in model rules" actionLabel="Reset" disabled={pending} onAction={() => void run(() => actions.resetRoster())} />
          )}
        </SettingsGroup>
      </SettingsSection>
    </SettingsSections>
  )
}

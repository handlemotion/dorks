import { useEffect, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { ROSTER_CATALOG, ROSTER_RUNTIME_INFO, ROSTER_RUNTIMES, type RosterView } from '@dorks/shared/roster'
import { useDorksClient, useStoreValue } from '@dorks/client/react'
import { Button } from '@dorks/ui/button'
import { usePending } from '../../lib/pending'
import { SettingsTextEditor } from './kit/fields'
import { SettingsButtonRow, SettingsGroup, SettingsGroupBody, SettingsLoadError, SettingsLoading, SettingsSection, SettingsSections, SettingsValueRow, StatusDot, useSettingsForm } from './kit'

// Settings › Models (docs/roster.md): the subscriptions the member's dorks can run models on, and the guide they pick by, in the
// member's own words. Dorks read the guide and the models they can run now, and pick the model and effort for each worker themselves.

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
            return view.connected[r] ? (
              <SettingsValueRow key={r} label={ROSTER_RUNTIME_INFO[r].via} description={names} value={<Connected />} />
            ) : (
              <SettingsButtonRow
                key={r}
                label={ROSTER_RUNTIME_INFO[r].via}
                description={names}
                actionLabel="Connect"
                onAction={() => void navigate({ to: '/settings/$page', params: { page: 'connections' } })}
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
            <SettingsGroupBody>
              <span>
                <Button type="button" variant="link" size="sm" disabled={pending} onClick={() => void run(() => actions.resetRoster()) /* settings-kit: allow: the one small link the page keeps */}>
                  Reset to default
                </Button>
              </span>
            </SettingsGroupBody>
          )}
        </SettingsGroup>
      </SettingsSection>
    </SettingsSections>
  )
}

function Connected() {
  return (
    <span className="flex items-center gap-2">
      <StatusDot tone="success" />
      Connected
    </span>
  )
}

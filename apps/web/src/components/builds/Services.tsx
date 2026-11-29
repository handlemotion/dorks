import { useState } from 'react'
import { ServerIcon } from 'lucide-react'
import type { BuildService, BuildView } from '@dorks/client'
import { Button } from '@dorks/ui/button'
import { EmptyState } from '../EmptyState'
import { SettingsAddRow, SettingsGroup, SettingsSection } from '../settings/kit'
import { ROW, RowText, Tag } from './shared'
import { ServiceDialog } from './ServiceDialog'

/** What a service row says under its name: where it runs and on which port. */
export function serviceWhere(s: BuildService) {
  return `~/work${s.cwd ? `/${s.cwd}` : ''}${s.port ? ` · port ${s.port}` : ''}`
}

export function Services({ build }: { build: BuildView }) {
  const [editing, setEditing] = useState<BuildService | 'new' | null>(null)
  return (
    <SettingsSection title="Services">
      {build.services.length === 0 ? (
        <EmptyState figure="plug" title="No services yet" description="Add the dev server, and agents start it warm to test their changes against it.">
          <Button size="sm" variant="outline" onClick={() => setEditing('new')}>
            Add service
          </Button>
        </EmptyState>
      ) : (
        <SettingsGroup label="services">
          {build.services.map((s) => (
            <div key={s.name} className={ROW}>
              <ServerIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <RowText
                title={
                  <>
                    <span className="font-mono text-xs">{s.name}</span> <code className="font-mono text-xs text-muted-foreground">{s.command}</code>
                  </>
                }
                description={serviceWhere(s)}
              />
              {s.preview && <Tag>Preview</Tag>}
              <Button size="sm" variant="outline" aria-label={`edit ${s.name}`} onClick={() => setEditing(s)}>
                Edit
              </Button>
            </div>
          ))}
          <SettingsAddRow label="Add a service" onClick={() => setEditing('new')} />
        </SettingsGroup>
      )}
      {editing && <ServiceDialog build={build} service={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </SettingsSection>
  )
}

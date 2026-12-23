import { useState } from 'react'
import { ServerIcon } from '@dorks/ui/icons'
import type { BuildService, BuildView } from '@dorks/client'
import { Dialog, DialogContent } from '@dorks/ui/dialog'
import { Button } from '@dorks/ui/button'
import { EmptyState } from '../EmptyState'
import { SettingsAddRow, SettingsButtonRow, SettingsGroup } from '../settings/kit'
import { SettingsEmptyState } from '../settings/kit/empty'
import { SettingsDialogHeader } from '../settings/kit/dialog'
import { ROW, RowText, Tag } from './shared'
import { ServiceDialog } from './ServiceDialog'

/** What a service row says under its name: where it runs and on which port. */
export function serviceWhere(s: BuildService) {
  return `~/work${s.cwd ? `/${s.cwd}` : ''}${s.port ? ` · port ${s.port}` : ''}`
}

export function Services({ build, compact = false }: { build: BuildView; compact?: boolean }) {
  const [open, setOpen] = useState(false)
  if (!compact) return <ServiceList build={build} />
  const count = build.services.length
  return (
    <>
      <SettingsButtonRow label="Services" description={count ? `${count} configured` : 'None configured'} actionLabel="Manage" onAction={() => setOpen(true)} />
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="flex max-h-dvh flex-col">
          <SettingsDialogHeader title="Services" />
          <div data-slot="dialog-body" className="min-h-0 overflow-y-auto">
            <ServiceList build={build} inDialog />
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}

function ServiceList({ build, inDialog }: { build: BuildView; inDialog?: boolean }) {
  const [editing, setEditing] = useState<BuildService | 'new' | null>(null)
  const ServiceEmpty = inDialog ? EmptyState : SettingsEmptyState
  return (
    <>
      {build.services.length === 0 ? (
        <ServiceEmpty face="asleep" title="No services yet" description="Add a service for agents to run when they verify changes.">
          <Button size="sm" variant="outline" onClick={() => setEditing('new')}>
            Add service
          </Button>
        </ServiceEmpty>
      ) : (
        <SettingsGroup label="services">
          {build.services.map((s) => (
            <div key={s.name} className={ROW}>
              <ServerIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <RowText title={<span className="font-mono text-xs">{s.name}</span>} description={serviceWhere(s)} />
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
    </>
  )
}

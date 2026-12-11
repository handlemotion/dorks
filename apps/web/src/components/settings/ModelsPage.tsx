import { useEffect, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { ArrowDownIcon, ArrowUpIcon, Trash2Icon } from 'lucide-react'
import {
  ROSTER_CATALOG,
  ROSTER_EFFORTS,
  ROSTER_EFFORT_LABEL,
  ROSTER_ROLE_LABEL,
  ROSTER_ROLES,
  ROSTER_RUNTIME_INFO,
  ROSTER_RUNTIMES,
  type Roster,
  type RosterEffort,
  type RosterModel,
  type RosterModelView,
  type RosterRole,
  type RosterView,
} from '@dorks/shared/roster'
import { useDorksClient, useStoreValue } from '@dorks/client/react'
import { Button } from '@dorks/ui/button'
import { Checkbox } from '@dorks/ui/checkbox'
import { Field, FieldDescription, FieldLabel } from '@dorks/ui/field'
import { Input } from '@dorks/ui/input'
import { NativeSelect, NativeSelectOption } from '@dorks/ui/native-select'
import { usePending } from '../../lib/pending'
import { SettingsCheckboxLabel, SettingsTextEditor } from './kit/fields'
import {
  SettingsAddRow,
  SettingsButtonRow,
  SettingsDialog,
  SettingsGroup,
  SettingsLoadError,
  SettingsLoading,
  SettingsRow,
  SettingsSection,
  SettingsSections,
  SettingsMenuRow,
  SettingsValueRow,
  StatusDot,
  useSettingsForm,
} from './kit'

// Settings › Models (docs/roster.md): the member's model roster. Which model each kind of task gets (the dork itself runs on the
// orchestration pick), at which effort, and the hard rules that bind the picks. A model is available only while the subscription that
// runs it is connected, so the picks follow what the member pays for. Every change saves at once, except the notes (the toast).

const SOURCE: Record<Roster['source'], string> = {
  default: 'Built from your connections. Change anything to make it yours.',
  template: 'From a template.',
  custom: 'Yours.',
}

/** The roster as the API takes it: the view's models without what the Worker adds (provider, availability). */
const plain = (r: RosterView['roster']): Roster => ({
  ...r,
  source: 'custom',
  models: r.models.map(({ id, runtime, model, name, strengths, roles, efforts }) => ({ id, runtime, model, name, strengths, roles, efforts })),
})

export function ModelsPage() {
  const client = useDorksClient()
  const view = useStoreValue(client.roster())
  if (view.data === undefined) return view.status === 'error' ? <SettingsLoadError what="your model roster" /> : <SettingsLoading rows={8} />
  return <RosterEditor view={view.data} />
}

function RosterEditor({ view }: { view: RosterView }) {
  const { actions } = useDorksClient()
  const { run, pending } = usePending()
  const navigate = useNavigate()
  const [editing, setEditing] = useState<RosterModelView | 'new' | null>(null)
  const [addingRule, setAddingRule] = useState(false)
  const roster = view.roster
  const save = (next: Roster) => run(() => actions.saveRoster(next))
  const models = roster.models
  const move = (i: number, by: number) => {
    const next = [...models]
    const [m] = next.splice(i, 1)
    next.splice(i + by, 0, m!)
    void save({ ...plain(roster), models: plain({ ...roster, models: next }).models })
  }
  const anyConnected = ROSTER_RUNTIMES.some((r) => view.connected[r])
  return (
    <SettingsSections>
      <SettingsSection title="Subscriptions" description="Your dorks pick only from models you can run now.">
        <SettingsGroup label="subscriptions">
          {ROSTER_RUNTIMES.map((r) => {
            const on = view.connected[r]
            const names = ROSTER_CATALOG.filter((c) => c.runtime === r)
              .map((c) => c.name)
              .join(', ')
            return on ? (
              <SettingsValueRow key={r} label={ROSTER_RUNTIME_INFO[r].via} description={`${ROSTER_RUNTIME_INFO[r].provider}: ${names}`} value={<Connected on />} />
            ) : (
              <SettingsButtonRow
                key={r}
                label={ROSTER_RUNTIME_INFO[r].via}
                description={`${ROSTER_RUNTIME_INFO[r].provider}: ${names}`}
                actionLabel="Connect"
                onAction={() => void navigate({ to: '/settings/$page', params: { page: 'connections' } })}
              />
            )
          })}
        </SettingsGroup>
      </SettingsSection>

      <SettingsSection title="Roster" count={models.length} description={`${SOURCE[roster.source]} Each task goes to the first available model listed for it.`}>
        <SettingsGroup label="roster models">
          {models.map((m, i) => (
            <SettingsRow
              key={m.id}
              label={
                <span className="flex min-w-0 items-center gap-2">
                  <StatusDot tone={m.available ? 'success' : 'idle'} />
                  <span className="truncate">{m.name}</span>
                  {!m.available && <span className="text-xs text-muted-foreground">Not connected</span>}
                </span>
              }
              description={
                <span className="flex min-w-0 flex-col gap-0.5">
                  {m.strengths && <span>{m.strengths}</span>}
                  <span>
                    {m.provider} · {m.roles.map((r) => ROSTER_ROLE_LABEL[r]).join(', ') || 'No tasks'} · {m.efforts.map(effortLabel).join(' or ')}
                  </span>
                </span>
              }
              control={
                <>
                  <Button type="button" variant="ghost" size="icon-sm" aria-label={`Move ${m.name} up`} disabled={pending || i === 0} onClick={() => move(i, -1)}>
                    <ArrowUpIcon />
                  </Button>
                  <Button type="button" variant="ghost" size="icon-sm" aria-label={`Move ${m.name} down`} disabled={pending || i === models.length - 1} onClick={() => move(i, 1)}>
                    <ArrowDownIcon />
                  </Button>
                  <Button type="button" variant="outline" size="sm" disabled={pending} onClick={() => setEditing(m)}>
                    Edit
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Remove ${m.name}`}
                    disabled={pending}
                    onClick={() => void save({ ...plain(roster), models: plain(roster).models.filter((x) => x.id !== m.id) })}
                  >
                    <Trash2Icon />
                  </Button>
                </>
              }
            />
          ))}
          <SettingsAddRow label="Add a model" disabled={pending || models.length >= ROSTER_CATALOG.length} onClick={() => setEditing('new')} />
        </SettingsGroup>
      </SettingsSection>

      <SettingsSection
        title="Picks"
        description={
          anyConnected ? 'What each kind of task gets now. The dork itself runs on the orchestration pick.' : 'Nothing is connected: dorks start on Claude Opus 5.5 until you connect a subscription.'
        }
      >
        <SettingsGroup label="picks">
          {ROSTER_ROLES.map((r) => {
            const p = view.picks[r]
            return <SettingsValueRow key={r} label={ROSTER_ROLE_LABEL[r]} value={p ? `${p.name} · ${effortLabel(p.effort)}` : 'None available'} tone={p ? 'default' : 'muted'} />
          })}
        </SettingsGroup>
      </SettingsSection>

      <SettingsSection title="Rules" count={roster.rules.length} description="Your dorks follow these when they pick.">
        <SettingsGroup label="rules">
          {roster.rules.map((rule, i) => (
            <SettingsRow
              key={i}
              label={<span className="whitespace-normal">{rule}</span>}
              control={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Remove rule"
                  disabled={pending}
                  onClick={() => void save({ ...plain(roster), rules: roster.rules.filter((_, j) => j !== i) })}
                >
                  <Trash2Icon />
                </Button>
              }
            />
          ))}
          <SettingsMenuRow
            label="Highest Effort"
            disabled={pending}
            value={roster.maxEffort ?? 'max'}
            options={ROSTER_EFFORTS.map((e) => ({ value: e, label: e === 'max' ? 'Max (No Limit)' : effortLabel(e) }))}
            onValueChange={(e) => void save({ ...plain(roster), maxEffort: e === 'max' ? undefined : e })}
          />
          <SettingsAddRow label="Add a rule" disabled={pending} onClick={() => setAddingRule(true)} />
        </SettingsGroup>
      </SettingsSection>

      <Notes roster={roster} />

      <SettingsSection title="Templates">
        <SettingsGroup label="templates">
          {view.templates.map((t) => (
            <SettingsButtonRow key={t.id} label={t.name} description={t.description} actionLabel="Import" disabled={pending} onAction={() => void run(() => actions.importRosterTemplate(t.id))} />
          ))}
          <SettingsButtonRow
            label="Default"
            description="Picks built from your connections"
            actionLabel="Reset"
            disabled={pending || roster.source === 'default'}
            onAction={() => void run(() => actions.resetRoster())}
          />
        </SettingsGroup>
      </SettingsSection>

      <ModelDialog
        editing={editing}
        roster={roster}
        onClose={() => setEditing(null)}
        onSave={async (m) => {
          const base = plain(roster)
          const at = base.models.findIndex((x) => x.id === (editing !== 'new' && editing ? editing.id : m.id))
          const next = at >= 0 ? base.models.map((x, i) => (i === at ? m : x)) : [...base.models, m]
          if (await save({ ...base, models: next })) setEditing(null)
        }}
      />
      <RuleDialog
        open={addingRule}
        onClose={() => setAddingRule(false)}
        onAdd={async (rule) => {
          if (await save({ ...plain(roster), rules: [...roster.rules, rule] })) setAddingRule(false)
        }}
      />
    </SettingsSections>
  )
}

const effortLabel = (e: RosterEffort) => ROSTER_EFFORT_LABEL[e]

function Connected({ on }: { on: boolean }) {
  return (
    <span className="flex items-center gap-2">
      <StatusDot tone={on ? 'success' : 'idle'} />
      {on ? 'Connected' : 'Not connected'}
    </span>
  )
}

/** The notes the dorks read with the roster, saved from the page's toast. */
function Notes({ roster }: { roster: RosterView['roster'] }) {
  const { actions } = useDorksClient()
  const [notes, setNotes] = useState(roster.notes)
  useEffect(() => setNotes(roster.notes), [roster.notes])
  useSettingsForm('roster-notes', {
    dirty: notes !== roster.notes,
    save: () => actions.saveRoster({ ...plain(roster), notes }),
    reset: () => setNotes(roster.notes),
  })
  return (
    <SettingsSection title="Notes" description="Anything else your dorks should know when they pick. Markdown.">
      <SettingsGroup label="notes">
        <SettingsTextEditor aria-label="Roster notes" placeholder="Fable for anything a customer sees first." value={notes} onChange={(e) => setNotes(e.target.value)} />
      </SettingsGroup>
    </SettingsSection>
  )
}

function ModelDialog({ editing, roster, onClose, onSave }: { editing: RosterModelView | 'new' | null; roster: RosterView['roster']; onClose: () => void; onSave: (m: RosterModel) => Promise<void> }) {
  const { pending, run } = usePending()
  const free = ROSTER_CATALOG.filter((c) => !roster.models.some((m) => m.id === c.id))
  const [id, setId] = useState('')
  const [strengths, setStrengths] = useState('')
  const [roles, setRoles] = useState<RosterRole[]>([])
  const [efforts, setEfforts] = useState<RosterEffort[]>([])
  useEffect(() => {
    if (!editing) return
    const m = editing === 'new' ? null : editing
    setId(m?.id ?? free[0]?.id ?? '')
    setStrengths(m?.strengths ?? '')
    setRoles(m?.roles ?? [])
    setEfforts(m?.efforts ?? ['high'])
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset only when the dialog opens on a model
  }, [editing])
  const known = ROSTER_CATALOG.find((c) => c.id === id)
  const toggle = <T,>(list: T[], v: T, on: boolean) => (on ? [...list, v] : list.filter((x) => x !== v))
  return (
    <SettingsDialog
      open={editing !== null}
      onOpenChange={(open) => !open && onClose()}
      title={editing === 'new' ? 'Add a model' : `Edit ${editing?.name ?? ''}`}
      submitLabel={editing === 'new' ? 'Add' : 'Save'}
      disabled={!known || !efforts.length}
      pending={pending}
      onSubmit={() =>
        void run(() =>
          onSave({
            id: known!.id,
            runtime: known!.runtime,
            model: known!.model,
            name: known!.name,
            strengths: strengths.trim(),
            // In the page's order, whatever order they were ticked in.
            roles: ROSTER_ROLES.filter((r) => roles.includes(r)),
            efforts: [...efforts].sort((a, b) => (a === efforts[0] ? -1 : b === efforts[0] ? 1 : ROSTER_EFFORTS.indexOf(a) - ROSTER_EFFORTS.indexOf(b))),
          }),
        )
      }
    >
      {editing === 'new' && (
        <Field>
          <FieldLabel htmlFor="roster-model">Model</FieldLabel>
          <NativeSelect id="roster-model" value={id} onChange={(e) => setId(e.target.value)}>
            {free.map((c) => (
              <NativeSelectOption key={c.id} value={c.id}>
                {c.name} ({ROSTER_RUNTIME_INFO[c.runtime].via})
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
      )}
      <Field>
        <FieldLabel htmlFor="roster-strengths">Best At</FieldLabel>
        <Input id="roster-strengths" autoComplete="off" placeholder="Merge-ready code and architecture" value={strengths} onChange={(e) => setStrengths(e.target.value)} />
      </Field>
      <Field>
        <FieldLabel>Tasks</FieldLabel>
        <div className="grid grid-cols-2 gap-2">
          {ROSTER_ROLES.map((r) => (
            <div key={r} className="flex items-center gap-2">
              <Checkbox id={`roster-role-${r}`} checked={roles.includes(r)} onCheckedChange={(on) => setRoles((l) => toggle(l, r, !!on))} />
              <SettingsCheckboxLabel htmlFor={`roster-role-${r}`}>{ROSTER_ROLE_LABEL[r]}</SettingsCheckboxLabel>
            </div>
          ))}
        </div>
      </Field>
      <Field>
        <FieldLabel>Effort</FieldLabel>
        <div className="grid grid-cols-3 gap-2">
          {ROSTER_EFFORTS.map((e) => (
            <div key={e} className="flex items-center gap-2">
              <Checkbox id={`roster-effort-${e}`} checked={efforts.includes(e)} onCheckedChange={(on) => setEfforts((l) => toggle(l, e, !!on))} />
              <SettingsCheckboxLabel htmlFor={`roster-effort-${e}`}>{effortLabel(e)}</SettingsCheckboxLabel>
            </div>
          ))}
        </div>
        <FieldDescription>The first one ticked is its usual effort.</FieldDescription>
      </Field>
    </SettingsDialog>
  )
}

function RuleDialog({ open, onClose, onAdd }: { open: boolean; onClose: () => void; onAdd: (rule: string) => Promise<void> }) {
  const { pending, run } = usePending()
  const [rule, setRule] = useState('')
  return (
    <SettingsDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) {
          setRule('')
          onClose()
        }
      }}
      title="Add a rule"
      submitLabel="Add"
      disabled={!rule.trim()}
      pending={pending}
      onSubmit={() =>
        void run(async () => {
          await onAdd(rule.trim())
          setRule('')
        })
      }
    >
      <Field>
        <FieldLabel htmlFor="roster-rule">Rule</FieldLabel>
        <Input id="roster-rule" autoComplete="off" placeholder="Keep architecture on Claude." value={rule} onChange={(e) => setRule(e.target.value)} />
      </Field>
    </SettingsDialog>
  )
}

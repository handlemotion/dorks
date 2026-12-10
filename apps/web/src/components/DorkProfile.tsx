import { useState, type ReactNode } from 'react'
import { ChevronRightIcon, Trash2Icon } from 'lucide-react'
import type { AutomationView } from '@dorks/client'
import { claudeModelChoices, modelLabel } from '@dorks/shared'
import { toast } from 'sonner'
import { errorMessage, useAutomations, useDorksClient, useSettings, useUsage } from '@dorks/client/react'
import { Button } from '@dorks/ui/button'
import { NativeSelect, NativeSelectOption } from '@dorks/ui/native-select'
import { Switch } from '@dorks/ui/switch'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@dorks/ui/dialog'
import { usePending } from '../lib/pending'
import { dorkIconState } from './DorkIcon'
import { WorkerFace } from './DorkFace'
import { fullestUsed } from './UsageMenu'
import { ProviderIcon } from './ChatComposer'
import { AGENT_NAMES, type DorkView } from './SessionChat'
import { since, upcoming } from '../lib/time'

type Session = { id: string; title: string; state: DorkView['state']; needsAttention?: boolean; lastActivityAt: number }

const SESSION_STATE: Record<string, string> = { creating: 'Starting', waking: 'Starting', working: 'Working', idle: 'Done', sleeping: 'Done', error: 'Failed' }

/** Every row of every card is one height, a title over one line of detail, so the cards read as one list. */
const ROW = 'flex h-14 w-full min-w-0 items-center gap-3 px-3.5'

/**
 * A dork's Details, the first tab beside its thread (docs/modes.md, "Dorks"), under the status row that names it: the coding
 * sessions it runs, its routines, and the model and usage it runs on. Settings live with the dork, not in its composer. Routines are
 * read-only here (the dork makes and changes them from chat, docs/automations.md): each can be paused, resumed or deleted.
 */
export function DorkProfile({ dork, sessions, onOpenSession, onAsk }: { dork: DorkView; sessions: Session[]; onOpenSession: (id: string) => void; onAsk?: (text: string) => void }) {
  const usage = useUsage()
  const used = usage ? fullestUsed(usage, dork.provider) : undefined
  const sorted = [...sessions].sort((a, b) => b.lastActivityAt - a.lastActivityAt)
  // Its routines (docs/automations.md): what wakes this dork. A suggestion waiting for its card's Add is listed too, marked so.
  const jobs = (useAutomations() ?? []).filter((a) => a.dorkId === dork.id)
  const ask = onAsk && (
    <Button size="sm" variant="outline" onClick={() => onAsk('Set up a routine: ')}>
      Ask
    </Button>
  )
  const [deleting, setDeleting] = useState<AutomationView>()
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-(--details-edge) pt-4 pb-6" data-testid="dork-profile">
      <ProfileSection title="Workers">
        {sorted.length ? (
          sorted.map((s) => (
            <button key={s.id} type="button" onClick={() => onOpenSession(s.id)} className={`${ROW} text-left outline-none hover:bg-foreground/[0.03] focus-visible:bg-foreground/[0.05]`}>
              <WorkerFace size={24} id={s.id} state={dorkIconState(s.state, { attention: s.needsAttention })} label={s.needsAttention ? 'Needs you' : (SESSION_STATE[s.state] ?? s.state)} />
              <RowText label={s.title} detail={`${s.needsAttention ? 'Needs you' : (SESSION_STATE[s.state] ?? s.state)} · ${since(s.lastActivityAt)}`} />
              <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            </button>
          ))
        ) : (
          <div className={ROW}>
            <RowText label="None yet" detail="It starts one when there is code to write." />
          </div>
        )}
      </ProfileSection>
      <ProfileSection title="Routines">
        {jobs.map((job) => (
          <RoutineRow key={job.id} routine={job} onDelete={() => setDeleting(job)} />
        ))}
        <div className={ROW}>
          <RowText label={jobs.length ? 'Another routine' : 'No routines yet'} detail="Ask it for a reminder or a regular check." />
          {ask}
        </div>
      </ProfileSection>
      <DeleteRoutine routine={deleting} onClose={() => setDeleting(undefined)} />
      <ProfileSection title="Runs on">
        <ModelRow dork={dork} />
        {used !== undefined && (
          <div className={ROW}>
            <RowText label="Usage" />
            <span
              role="meter"
              aria-label="Usage"
              aria-valuenow={Math.round(used * 100)}
              aria-valuemin={0}
              aria-valuemax={100}
              className="h-1.5 w-24 shrink-0 overflow-hidden rounded-full bg-foreground/[0.08]"
            >
              <span className="block h-full rounded-full bg-foreground/70" style={{ width: `${Math.min(100, Math.round(used * 100))}%` }} />
            </span>
            <span className="w-9 shrink-0 text-right text-sm text-muted-foreground tabular-nums">{Math.round(used * 100)}%</span>
          </div>
        )}
      </ProfileSection>
      {(dork.instructions || dork.selfChanges?.length) && (
        // What it set up for itself from chat (docs/self-config.md): the owner's standing instructions, and its latest changes.
        <ProfileSection title="Setup">
          {dork.instructions && (
            <div className="flex min-w-0 flex-col gap-0.5 px-3.5 py-2.5" data-testid="dork-instructions">
              <span className="text-sm">Instructions</span>
              <span data-selectable className="line-clamp-4 text-xs whitespace-pre-wrap text-muted-foreground">
                {dork.instructions}
              </span>
            </div>
          )}
          {dork.selfChanges?.slice(0, 6).map((c) => (
            <div key={c.id} className={ROW} data-testid="self-change" data-status={c.status}>
              <RowText label={c.summary} detail={`${CHANGE_STATUS[c.status] ?? c.status} · ${since(c.at)}`} />
            </div>
          ))}
        </ProfileSection>
      )}
    </div>
  )
}

/** How a change it made to itself stands: done at once, waiting on the owner's card, or how the owner answered. */
const CHANGE_STATUS: Record<string, string> = {
  applied: 'Done',
  pending: 'Waiting for you',
  allowed: 'You allowed it',
  always: 'Always allowed',
  denied: 'You denied it',
  failed: 'Failed',
  replaced: 'Asked again',
}

function ProfileSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2" aria-label={title}>
      <h3 className="px-3.5 text-xs font-medium text-muted-foreground">{title}</h3>
      <div className="flex flex-col divide-y divide-border overflow-hidden rounded-[12px] border border-border bg-background">{children}</div>
    </section>
  )
}

/** A row's words: its title, and one line of detail under it when it has one. */
function RowText({ label, detail }: { label: string; detail?: string }) {
  return (
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="truncate text-sm">{label}</span>
      {detail && <span className="truncate text-xs text-muted-foreground">{detail}</span>}
    </span>
  )
}

/** When a routine runs, in a few words: its next time, or what wakes it. */
function routineWhen(r: AutomationView): string {
  if (r.suggested) return 'Suggested · waiting for Add in the chat'
  if (!r.enabled) return 'Paused'
  if (r.nextRunAt) return `Next ${upcoming(r.nextRunAt)}`
  return 'When something happens'
}

/** One routine: its name and when it runs, a switch to pause or resume it, and Delete. A suggestion is added from its card, not here. */
function RoutineRow({ routine: r, onDelete }: { routine: AutomationView; onDelete: () => void }) {
  const { actions } = useDorksClient()
  const { run, pending } = usePending()
  const toggle = (on: boolean) =>
    void run(() =>
      actions.updateAutomation(r.id, { enabled: on }).catch((e: unknown) => toast.error(on ? 'Could not resume the routine' : 'Could not pause the routine', { description: errorMessage(e) })),
    )
  return (
    <div className={ROW} data-testid="routine-row">
      <RowText label={r.name} detail={routineWhen(r)} />
      {!r.suggested && <Switch size="sm" aria-label={r.enabled ? `Pause ${r.name}` : `Resume ${r.name}`} checked={r.enabled} disabled={pending} onCheckedChange={toggle} />}
      <Button size="icon-sm" variant="ghost" aria-label={`Delete ${r.name}`} onClick={onDelete}>
        <Trash2Icon />
      </Button>
    </div>
  )
}

function DeleteRoutine({ routine: r, onClose }: { routine?: AutomationView; onClose: () => void }) {
  const { actions } = useDorksClient()
  const { run, pending } = usePending()
  return (
    <Dialog open={!!r} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader className="gap-2">
          <DialogTitle className="text-sm font-medium">Delete {r?.name}?</DialogTitle>
          <DialogDescription className="text-sm leading-5">It stops running and its history is gone. To stop it for a while, pause it instead.</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" size="sm" />}>Cancel</DialogClose>
          <Button
            variant="destructive"
            size="sm"
            disabled={pending || !r}
            onClick={() =>
              void run(async () => {
                try {
                  if (r) await actions.deleteAutomation(r.id)
                  onClose()
                } catch (e) {
                  toast.error('Could not delete the routine', { description: errorMessage(e) })
                }
              })
            }
          >
            Delete
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** The model a dork runs on: a Claude dork's is chosen here, the other agents' only shown. */
function ModelRow({ dork }: { dork: DorkView }) {
  const model = dork.agentModel ?? dork.model
  const { actions } = useDorksClient()
  const settings = useSettings()
  // A Claude dork's model is changed here; its next turn runs on it (the other agents pick theirs in the composer).
  const choices = dork.provider === 'claude' ? claudeModelChoices(dork.modelChoices?.length ? dork.modelChoices : settings?.claudeModels).filter((c) => c.model !== 'default') : []
  const choose = (next: string) => {
    const picked = choices.find((c) => c.model === next)
    const effort = picked?.efforts.some((e) => e === dork.effort) ? dork.effort : undefined
    actions.chooseModel(dork.id, next || null, effort ?? null, false).catch((e: unknown) => toast.error('Could not change the model', { description: errorMessage(e) }))
  }
  return (
    <div className={ROW}>
      <RowText label="Model" />
      {choices.length ? (
        <span className="flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground">
          <ProviderIcon provider={dork.provider} />
          <NativeSelect
            aria-label="Model"
            size="sm"
            value={choices.find((c) => c.model === dork.model || c.resolved === (dork.model ?? dork.agentModel))?.model ?? ''}
            onChange={(e) => choose(e.target.value)}
            disabled={dork.archived}
          >
            {!choices.some((c) => c.model === dork.model || c.resolved === (dork.model ?? dork.agentModel)) && <NativeSelectOption value="">{model ?? 'Default'}</NativeSelectOption>}
            {choices.map((c) => (
              <NativeSelectOption key={c.model} value={c.model}>
                {modelLabel(c)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </span>
      ) : (
        <span className="flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground">
          <ProviderIcon provider={dork.provider} />
          <span className="truncate">{model ? `${AGENT_NAMES[dork.provider]} · ${model}` : AGENT_NAMES[dork.provider]}</span>
        </span>
      )}
    </div>
  )
}

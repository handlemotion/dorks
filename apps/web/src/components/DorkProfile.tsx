import { useState, type ReactNode } from 'react'
import { ChevronDownIcon, Trash2Icon } from 'lucide-react'
import type { AutomationView } from '@dorks/client'
import { claudeModelChoices, modelLabel } from '@dorks/shared'
import { toast } from 'sonner'
import { errorMessage, useAutomations, useDorks, useDorksClient, useSettings, useUsage } from '@dorks/client/react'
import { Button } from '@dorks/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@dorks/ui/dropdown-menu'
import { Switch } from '@dorks/ui/switch'
import { Input } from '@dorks/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@dorks/ui/popover'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@dorks/ui/dialog'
import { usePending } from '../lib/pending'
import { fullestUsed } from './UsageMenu'
import { AGENT_NAMES, type DorkView } from './SessionChat'
import { since, upcoming } from '../lib/time'
import { faceSeedOf, pickFaceSeed } from '../lib/faceSeed'
import { DorkFace, facePalette } from './DorkFace'
import { faceRestState } from './DorkIcon'
import { FaceShuffle } from './NewDorkDialog'

/** Every row of every card is one height, a title over one line of detail, so the cards read as one list. */
export const PROFILE_ROW = 'flex h-12 w-full min-w-0 items-center gap-3 px-3.5'

/**
 * A dork's Details, the one panel beside its thread (docs/modes.md, "Dorks"): what it runs on (model, usage; settings live with the
 * dork, not in its composer), its routines, what it set up for itself, then `pullRequests` (CrewDetails: its workers' PRs). Its
 * workers are not listed: the sidebar lists them under the dork's ball. Routines are read-only here (the dork makes and changes them
 * from chat, docs/automations.md): each can be paused, resumed or deleted.
 */
export function DorkProfile({ dork, onAsk, pullRequests }: { dork: DorkView; onAsk?: (text: string) => void; pullRequests?: ReactNode }) {
  // Its routines (docs/automations.md): what wakes this dork. A suggestion waiting for its card's Add is listed too, marked so.
  const jobs = (useAutomations() ?? []).filter((a) => a.dorkId === dork.id)
  const ask = onAsk && (
    <button type="button" className={VALUE_BUTTON} onClick={() => onAsk('Set up a routine: ')}>
      Ask
    </button>
  )
  const [deleting, setDeleting] = useState<AutomationView>()
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-(--details-edge) pt-6 pb-6" data-testid="dork-profile">
      <DorkIdentity dork={dork} />
      <RunsOn dork={dork} />
      <ProfileSection title="Routines">
        {jobs.map((job) => (
          <RoutineRow key={job.id} routine={job} onDelete={() => setDeleting(job)} />
        ))}
        <div className={PROFILE_ROW}>
          <RowText label={jobs.length ? 'Another routine' : 'No routines yet'} />
          {ask}
        </div>
      </ProfileSection>
      <DeleteRoutine routine={deleting} onClose={() => setDeleting(undefined)} />
      <FinishedWorkers dork={dork} />
      <DorkSetup dork={dork} />
      {pullRequests}
    </div>
  )
}

/** A settings row's value that opens a menu (or acts): secondary text, a small chevron, a quiet hover. */
const VALUE_BUTTON =
  '-mr-1.5 flex min-w-0 shrink-0 items-center gap-1 rounded-[6px] px-1.5 py-1 text-sm text-muted-foreground outline-none hover:bg-foreground/[0.04] hover:text-foreground focus-visible:bg-foreground/[0.05] data-popup-open:text-foreground'

/**
 * What it runs on, as settings rows (label left, value right): the model, a menu for a Claude dork (its next turn runs on the pick; the
 * other agents pick theirs in the composer), and how much of the plan's usage is spent, with a thin bar.
 */
function RunsOn({ dork }: { dork: DorkView }) {
  const usage = useUsage()
  const used = usage ? fullestUsed(usage, dork.provider) : undefined
  const model = dork.agentModel ?? dork.model
  const { actions } = useDorksClient()
  const settings = useSettings()
  const choices = dork.provider === 'claude' ? claudeModelChoices(dork.modelChoices?.length ? dork.modelChoices : settings?.claudeModels).filter((c) => c.model !== 'default') : []
  const current = choices.find((c) => c.model === dork.model || c.resolved === (dork.model ?? dork.agentModel))
  const label = current ? modelLabel(current) : model ? `${AGENT_NAMES[dork.provider]} · ${model}` : AGENT_NAMES[dork.provider]
  const choose = (next: string) => {
    const picked = choices.find((c) => c.model === next)
    const effort = picked?.efforts.some((e) => e === dork.effort) ? dork.effort : undefined
    actions.chooseModel(dork.id, next || null, effort ?? null, false).catch((e: unknown) => toast.error('Could not change the model', { description: errorMessage(e) }))
  }
  const percent = used === undefined ? undefined : Math.min(100, Math.round(used * 100))
  return (
    <ProfileSection title="Runs on">
      <div className={PROFILE_ROW}>
        <RowText label="Model" />
        {choices.length && !dork.archived ? (
          <DropdownMenu>
            <DropdownMenuTrigger render={<button type="button" aria-label={`Model: ${label}`} className={VALUE_BUTTON} />}>
              <span className="truncate">{label}</span>
              <ChevronDownIcon aria-hidden className="size-3.5 shrink-0" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-44">
              <DropdownMenuRadioGroup value={current?.model ?? ''} onValueChange={(v: string) => choose(v)}>
                {choices.map((c) => (
                  <DropdownMenuRadioItem key={c.model} value={c.model}>
                    {modelLabel(c)}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <span className="min-w-0 truncate text-sm text-muted-foreground">{label}</span>
        )}
      </div>
      {percent !== undefined && (
        <div className={PROFILE_ROW}>
          <RowText label="Usage" />
          <span className="flex shrink-0 items-center gap-2.5">
            <span role="meter" aria-label="Usage" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} className="h-1 w-16 overflow-hidden rounded-full bg-foreground/[0.08]">
              <span className="block h-full rounded-full bg-foreground/60" style={{ width: `${percent}%` }} />
            </span>
            <span className="text-sm text-muted-foreground tabular-nums">{percent}%</span>
          </span>
        </div>
      )}
    </ProfileSection>
  )
}

/** How long a settled worker with nothing open waits before its dork marks it done; one whose PRs all merged or closed goes at once. */
const AUTO_RESOLVE = [
  { hours: 6, label: 'After 6 hours' },
  { hours: 12, label: 'After 12 hours' },
  { hours: 24, label: 'After 1 day' },
  { hours: 48, label: 'After 2 days' },
  { hours: 168, label: 'After 1 week' },
  { hours: 0, label: 'Never' },
]

/** Finished workers (docs/crew.md): the dork archives a worker whose work is over, so it leaves the sidebar's active groups. */
function FinishedWorkers({ dork }: { dork: DorkView }) {
  const { actions } = useDorksClient()
  if (dork.autoResolveHours === undefined) return null
  const hours = dork.autoResolveHours
  const label = AUTO_RESOLVE.find((o) => o.hours === hours)?.label ?? `After ${hours} hours`
  const set = (next: number) => actions.setAutoResolve(dork.id, next).catch((e: unknown) => toast.error('Could not change when workers are done', { description: errorMessage(e) }))
  return (
    <ProfileSection title="Finished Workers">
      <div className={PROFILE_ROW}>
        <RowText label="Mark done when idle" detail="Merged or closed PRs are done at once" />
        {dork.archived ? (
          <span className="min-w-0 truncate text-sm text-muted-foreground">{label}</span>
        ) : (
          <DropdownMenu>
            <DropdownMenuTrigger render={<button type="button" aria-label={`Mark done when idle: ${label}`} className={VALUE_BUTTON} />}>
              <span className="truncate">{label}</span>
              <ChevronDownIcon aria-hidden className="size-3.5 shrink-0" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-40">
              <DropdownMenuRadioGroup value={String(hours)} onValueChange={(v: string) => void set(Number(v))}>
                {AUTO_RESOLVE.map((o) => (
                  <DropdownMenuRadioItem key={o.hours} value={String(o.hours)}>
                    {o.label}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </ProfileSection>
  )
}

/**
 * The dork's face and name at the top of its Details, centred, each changed in place: the face opens a small picker under it (New
 * dork's dice; a new face is kept only on Use), the name turns into a field (Enter or leaving it saves, Escape keeps the old one).
 */
function DorkIdentity({ dork }: { dork: DorkView }) {
  const { actions } = useDorksClient()
  const dorks = useDorks(false)
  const face = faceSeedOf(dork)
  const [picking, setPicking] = useState(false)
  const [draft, setDraft] = useState(face)
  const [name, setName] = useState<string>()
  const locked = !!dork.archived
  const rename = () => {
    const next = name?.trim()
    setName(undefined)
    if (!next || next === dork.title) return
    actions.renameDork(dork.id, next).catch((e: unknown) => toast.error('Could not rename it', { description: errorMessage(e) }))
  }
  const useFace = () => {
    setPicking(false)
    actions.setDorkFace(dork.id, draft).catch((e: unknown) => toast.error('Could not change its face', { description: errorMessage(e) }))
  }
  return (
    <section aria-label="Name and face" className="flex min-w-0 flex-col items-center gap-2 px-3" data-testid="dork-identity">
      <Popover
        open={picking}
        onOpenChange={(open) => {
          setPicking(open)
          if (open) setDraft(face)
        }}
      >
        <PopoverTrigger
          disabled={locked}
          render={
            <button type="button" aria-label="Change face" className="rounded-full outline-none hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" />
          }
        >
          <DorkFace state={faceRestState(dork.state)} seed={face} size={64} />
        </PopoverTrigger>
        <PopoverContent align="center" sideOffset={6} className="flex w-auto flex-row items-center gap-2 p-2">
          <FaceShuffle faceSeed={draft} size={36} testId="dork-face-draft" onReroll={() => setDraft((cur) => pickFaceSeed(dorks ?? [], facePalette(cur)))} />
          <Button size="xs" variant="ghost" onClick={() => setPicking(false)}>
            Cancel
          </Button>
          <Button size="xs" disabled={draft === face} onClick={useFace}>
            Use
          </Button>
        </PopoverContent>
      </Popover>
      {name !== undefined ? (
        <Input
          autoFocus
          aria-label="Name"
          maxLength={120}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={rename}
          onKeyDown={(e) => {
            if (e.key === 'Enter') rename()
            if (e.key === 'Escape') setName(undefined)
          }}
          className="h-8 w-full max-w-64 text-center text-[15px]"
        />
      ) : (
        <button
          type="button"
          disabled={locked}
          title="Rename"
          onClick={() => setName(dork.title)}
          className="max-w-full truncate rounded-[6px] px-1.5 py-1 text-center text-[15px] outline-none hover:bg-foreground/[0.04] focus-visible:bg-foreground/[0.05] disabled:hover:bg-transparent"
        >
          {dork.title}
        </button>
      )}
    </section>
  )
}

/** What it set up for itself from chat (docs/self-config.md): the owner's standing instructions, and its latest changes. */
function DorkSetup({ dork }: { dork: DorkView }) {
  if (!dork.instructions && !dork.selfChanges?.length) return null
  return (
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
        <div key={c.id} className={PROFILE_ROW} data-testid="self-change" data-status={c.status}>
          <RowText label={c.summary} detail={`${CHANGE_STATUS[c.status] ?? c.status} · ${since(c.at)}`} />
        </div>
      ))}
    </ProfileSection>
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

export function ProfileSection({ title, children }: { title: string; children: ReactNode }) {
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
    <div className={PROFILE_ROW} data-testid="routine-row">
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

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ComponentProps, type ComponentType, type KeyboardEvent, type ReactNode } from 'react'
import { toast } from 'sonner'
import { ChevronDownIcon, PlusIcon } from '@dorks/ui/icons'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@dorks/ui/dropdown-menu'
import { cn } from '@dorks/ui/cn'
import { errorMessage } from '@dorks/client/react'
import { Button } from '@dorks/ui/button'
import { Dialog, DialogClose, DialogContent, DialogFooter } from '@dorks/ui/dialog'
import { SettingsDialogHeader } from './kit/dialog'
import { Input } from '@dorks/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@dorks/ui/select'
import { DorkLoader, DorkPulse, PanelLoader } from '@dorks/ui/dork-loader'

/**
 * The settings kit. Its parts, rules and what enforces them: README.md beside this file. Add a pattern here (or in kit/), never in a page.
 *
 * After Omni's: a page is a stack of titled sections, a section holds one or more groups, and a group is a column of
 * rows (label and description on the left, the control on the right). A group is the one raised surface on the page: `--surface` with
 * the `--surface-line` hairline in light (white on the off-white frame is under 1.15:1), rows split by full 6% hairlines.
 */

export type SettingsIcon = ComponentType<{ className?: string }>

/** The page's stack of sections, 32px apart. */
export function SettingsSections({ children }: { children: ReactNode }) {
  return <div className="flex flex-col gap-8">{children}</div>
}

/**
 * A titled set of groups. The title is a muted label, inset to the rows' text, with an optional count and one-line description.
 *
 * NOT: a section for one row. A single action (sign out, leave, disconnect) is a row at the end of the group it belongs to, with no
 * description when its label says it all.
 * NOT: a button, select or link in the title row, or floating above the group. A section's title row holds only words. Its actions
 * live in its rows: a list ends with a `SettingsAddRow` (Add variable, Invite, Enter a code), an action on the whole section is a
 * `SettingsButtonRow` inside the group (Sign out all others, Manage billing), and saving is the bottom-right `SettingsSaveBar` toast.
 */
export function SettingsSection({ title, count, description, children }: { title: string; count?: number; description?: ReactNode; children: ReactNode }) {
  // The id is the section's anchor, for links that open a page at one section (the setup checklist's).
  return (
    <section id={sectionId(title)} aria-label={title} className={cn('flex min-w-0 scroll-mt-8 flex-col', description ? 'gap-3' : 'gap-2')}>
      <div className="flex min-h-7 min-w-0 flex-col justify-center ps-4 pe-3">
        <h2 className="text-sm text-muted-foreground">
          {title}
          {count !== undefined && <span className="ms-1.5 text-xs tabular-nums">{count}</span>}
        </h2>
        {description && <p className="mt-0.5 text-xs text-pretty text-muted-foreground">{description}</p>}
      </div>
      <div className="flex min-w-0 flex-col gap-2.5">{children}</div>
    </section>
  )
}

/** A section's anchor: `Pull request comments` → `pull-request-comments`. */
export const sectionId = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')

const GROUP = '@container flex min-w-0 flex-col divide-y divide-border overflow-hidden rounded-md border border-border bg-surface dark:border-transparent'

/** A raised column of rows. What it edits is saved from the bottom-right toast (`useSettingsForm`), never from a button beside it. */
export function SettingsGroup({ children, className, label }: { children: ReactNode; className?: string; label?: string }) {
  return (
    <div aria-label={label} className={cn(GROUP, className)}>
      {children}
    </div>
  )
}

/** Free content inside a group: an explanation, a progress bar, a list. Small and muted unless it says otherwise. */
export function SettingsGroupBody({ children, className, ...props }: ComponentProps<'div'>) {
  return (
    <div className={cn('flex flex-col gap-2 px-4 py-3 text-xs text-pretty text-muted-foreground [&_a]:text-foreground [&_a]:underline [&_a]:underline-offset-4', className)} {...props}>
      {children}
    </div>
  )
}

/**
 * Unsaved edits on a settings page, saved together from the bottom-right toast (`SettingsSaveBar`): each section that edits values calls
 * `useSettingsForm` with whether it changed, whether it can be saved, how to save it and how to put its stored values back. Switches
 * and selects that apply at once need none of this.
 */
export interface SettingsForm {
  /** Something differs from what is stored. */
  dirty: boolean
  /** What is typed can be saved (a name is not empty, a number is a number). Defaults to true. */
  valid?: boolean
  /** Saves it; throws to keep the page dirty and say why. */
  save: () => Promise<unknown>
  /** Back to the stored values. */
  reset: () => void
}

interface FormsContext {
  set: (id: string, form: SettingsForm | null) => void
  saveAll: () => Promise<void>
}

const Forms = createContext<FormsContext | null>(null)
const FormsState = createContext<{ dirty: boolean; valid: boolean; saving: boolean; saveAll: () => Promise<void>; discard: () => void } | null>(null)

/** Keeps a settings page's unsaved forms, for the bottom-right toast's Save and Discard. Key it by page so a page opens with stored values. */
export function SettingsFormsProvider({ children }: { children: ReactNode }) {
  const forms = useRef(new Map<string, SettingsForm>())
  const [flags, setFlags] = useState<Record<string, { dirty: boolean; valid: boolean }>>({})
  const [saving, setSaving] = useState(false)
  const set = useCallback((id: string, form: SettingsForm | null) => {
    if (form) forms.current.set(id, form)
    else forms.current.delete(id)
    setFlags((prev) => {
      const next = { ...prev }
      if (form) next[id] = { dirty: form.dirty, valid: form.valid ?? true }
      else delete next[id]
      return prev[id]?.dirty === next[id]?.dirty && prev[id]?.valid === next[id]?.valid ? prev : next
    })
  }, [])
  const saveAll = useCallback(async () => {
    const dirty = [...forms.current.values()].filter((f) => f.dirty)
    if (!dirty.length || dirty.some((f) => f.valid === false)) return
    setSaving(true)
    try {
      // One after another: two saves of the same settings row must not race.
      for (const f of dirty) await f.save()
      toast.success('Saved')
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }, [])
  const discard = useCallback(() => forms.current.forEach((f) => f.dirty && f.reset()), [])
  const all = Object.values(flags)
  const dirty = all.some((f) => f.dirty)
  const valid = all.every((f) => !f.dirty || f.valid)
  const api = useMemo(() => ({ set, saveAll }), [set, saveAll])
  const state = useMemo(() => ({ dirty, valid, saving, saveAll, discard }), [dirty, valid, saving, saveAll, discard])
  return (
    <Forms.Provider value={api}>
      <FormsState.Provider value={state}>
        {children}
        <SettingsSaveBar />
      </FormsState.Provider>
    </Forms.Provider>
  )
}

/** Registers a section's form with the page (see `SettingsForm`). Outside a settings page (Builds), it does nothing. */
export function useSettingsForm(id: string, form: SettingsForm) {
  const ctx = useContext(Forms)
  const latest = useRef(form)
  latest.current = form
  const { dirty, valid = true } = form
  useEffect(() => {
    ctx?.set(id, { dirty, valid, save: () => latest.current.save(), reset: () => latest.current.reset() })
  }, [ctx, id, dirty, valid])
  useEffect(() => () => ctx?.set(id, null), [ctx, id])
}

/** Enter in a settings input saves the page, as a form would. */
export function useSaveOnEnter() {
  const ctx = useContext(Forms)
  return (e: KeyboardEvent<HTMLInputElement>) => {
    // Inside a form that does one thing (SettingsFormGroup), Enter submits that form, as a browser does.
    if (e.key !== 'Enter' || !ctx || e.nativeEvent.isComposing || e.currentTarget.form) return
    e.preventDefault()
    void ctx.saveAll()
  }
}

const UNSAVED_TOAST = 'settings-unsaved'

/**
 * The page's Save: the app's own toast (Sonner, as styled in @dorks/ui), in the bottom-right corner while something is unsaved, with
 * Discard and Save as its buttons. Nothing else on a settings page saves, and nothing sits in the page's header for it. Rendered by
 * `SettingsFormsProvider`; it draws nothing itself.
 */
export function SettingsSaveBar() {
  const state = useContext(FormsState)
  const dirty = !!state?.dirty
  const latest = useRef(state)
  latest.current = state
  // Swiped away while something is still unsaved, it comes back: the changes are still there.
  const [shown, reshow] = useState(0)
  useEffect(() => {
    if (!dirty) return void toast.dismiss(UNSAVED_TOAST)
    toast('Unsaved changes', {
      id: UNSAVED_TOAST,
      position: 'bottom-right',
      duration: Infinity,
      closeButton: false,
      onDismiss: () => latest.current?.dirty && reshow((n) => n + 1),
      cancel: { label: 'Discard', onClick: () => latest.current?.discard() },
      action: {
        label: 'Save',
        onClick: (e) => {
          // Sonner closes a toast on its action; this one stays until the save lands (and goes when nothing is unsaved).
          e.preventDefault()
          const now = latest.current
          if (!now || now.saving) return
          if (!now.valid) return void toast.error('A value cannot be saved as it is: correct it, then save.')
          void now.saveAll()
        },
      },
    })
  }, [dirty, shown])
  useEffect(() => () => void toast.dismiss(UNSAVED_TOAST), [])
  return null
}

/**
 * A form that does one thing with what is typed (Connect, Copy) rather than saving settings: its button is the last row of the form's
 * group (`SettingsButtonRow` with `submit`). Plain settings are saved from the bottom-right toast (`useSettingsForm`).
 */
/** A form whose last row submits it (`SettingsButtonRow` with `submit`): a group of rows that does one thing with what is typed. */
export function SettingsFormGroup({ children, className, onSubmit, label, id }: { children: ReactNode; className?: string; onSubmit: () => void; label?: string; id: string }) {
  return (
    <form
      id={id}
      aria-label={label}
      className={cn(GROUP, className)}
      onSubmit={(e) => {
        e.preventDefault()
        e.stopPropagation()
        onSubmit()
      }}
    >
      {children}
    </form>
  )
}

/**
 * Adding something from a settings page (a variable, an invitation, an invitation code): a dialog with its fields stacked and the
 * action in its footer, opened from a button in the section's title row. The dialog closes when `onSubmit` succeeds.
 */
export function SettingsDialog({
  open,
  onOpenChange,
  title,
  description,
  submitLabel,
  disabled,
  pending,
  onSubmit,
  children,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description?: ReactNode
  submitLabel: string
  disabled?: boolean
  pending?: boolean
  onSubmit: () => void
  children: ReactNode
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form
          className="contents"
          onSubmit={(e) => {
            e.preventDefault()
            e.stopPropagation()
            if (!disabled && !pending) onSubmit()
          }}
        >
          <SettingsDialogHeader title={title} description={description} />
          <div data-slot="dialog-body" className="flex flex-col gap-4">
            {children}
          </div>
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" size="sm" />}>Cancel</DialogClose>
            <Button type="submit" size="sm" disabled={disabled || pending}>
              {submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

// Narrower than 448px (a phone), the control drops under the text and takes the row's width.
const ROW = 'flex min-h-13 w-full min-w-0 flex-col items-stretch gap-3 py-2.5 ps-4 pe-3 text-start @md:flex-row @md:items-center @md:gap-4'

/** A row's icon, label and description. */
function RowText({ icon: Icon, label, description, htmlFor }: { icon?: SettingsIcon; label: ReactNode; description?: ReactNode; htmlFor?: string }) {
  const title = <span className="block min-w-0 truncate text-sm leading-4 text-foreground">{label}</span>
  return (
    <div className="flex min-w-0 flex-1 items-center gap-3">
      {Icon && (
        <span className="-ms-1.5 flex size-8 shrink-0 items-center justify-center text-muted-foreground">
          <Icon className="size-4" />
        </span>
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        {htmlFor ? <label htmlFor={htmlFor}>{title}</label> : title}
        {description && <div className="text-xs leading-4 text-pretty text-muted-foreground">{description}</div>}
      </div>
    </div>
  )
}

export type SettingsRowProps = { icon?: SettingsIcon; label: ReactNode; description?: ReactNode; htmlFor?: string; className?: string; control?: ReactNode }

/** The generic row: text on the left, any control on the right. Use the typed rows below when one fits. */
export function SettingsRow({ control, className, ...text }: SettingsRowProps) {
  return (
    <div data-slot="settings-row" className={cn(ROW, className)}>
      <RowText {...text} />
      {control && <div className="flex min-w-0 shrink-0 items-center gap-2 @md:justify-end">{control}</div>}
    </div>
  )
}

/**
 * The one width of every control with text in it, inputs and selects alike: 224px (the row's width on a phone), as tall as the small
 * buttons. Only buttons size to their label. Number inputs drop the browser's spinner.
 */
export const SETTINGS_CONTROL_WIDTH = 'w-full min-w-0 @md:w-56 @md:flex-none'
export const SETTINGS_INPUT = cn('h-8', SETTINGS_CONTROL_WIDTH, '[appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none')

/** A short text value edited in place. Nothing sits beside the input: the page saves from the bottom-right toast, and Enter saves too. */
export function SettingsInputRow({
  id,
  icon,
  label,
  description,
  inputClassName,
  ...input
}: Omit<ComponentProps<'input'>, 'id' | 'className'> & { id: string; icon?: SettingsIcon; label: ReactNode; description?: ReactNode; inputClassName?: string }) {
  const enter = useSaveOnEnter()
  return (
    <SettingsRow
      icon={icon}
      label={label}
      description={description}
      htmlFor={id}
      control={<Input id={id} className={cn(SETTINGS_INPUT, inputClassName)} {...input} onKeyDown={input.onKeyDown ?? enter} />}
    />
  )
}

/** How a value reads: data, a state (Not set), a failure, or done. */
export const SETTINGS_TONE = {
  default: 'text-foreground',
  muted: 'text-muted-foreground',
  danger: 'text-destructive',
  success: 'text-emerald-600 dark:text-emerald-400',
} as const

/** A read-only fact: a login, a status, a count. `tone` colours states (Not set, Failed) rather than data. */
export function SettingsValueRow({
  value,
  mono,
  tone = 'default',
  valueTestId,
  ...text
}: Omit<SettingsRowProps, 'control'> & { value: ReactNode; mono?: boolean; tone?: keyof typeof SETTINGS_TONE; valueTestId?: string }) {
  return (
    <SettingsRow
      {...text}
      className="pe-4"
      control={
        <span data-testid={valueTestId} className={cn('max-w-64 truncate text-sm tabular-nums', mono && 'font-mono text-xs', SETTINGS_TONE[tone])}>
          {value}
        </span>
      }
    />
  )
}

/**
 * A row whose control is one action; `submit` makes it submit the form it sits in (`SettingsFormGroup`).
 *
 * NOT: a text-only (ghost or link) button in a row. A row's button is outlined, solid for the one thing the row is for (Connect,
 * Upgrade), red only for the last section's sign out, leave or delete. Ghost stays for icon-only buttons (a row's menu, a trash can).
 */
export function SettingsButtonRow({
  actionLabel,
  onAction,
  submit,
  disabled,
  variant = 'outline',
  ...text
}: Omit<SettingsRowProps, 'control'> & { actionLabel: string; onAction?: () => void; submit?: boolean; disabled?: boolean; variant?: 'outline' | 'default' | 'destructive' }) {
  return (
    <SettingsRow
      {...text}
      control={
        <Button type={submit ? 'submit' : 'button'} size="sm" variant={variant} disabled={disabled} onClick={onAction}>
          {actionLabel}
        </Button>
      }
    />
  )
}

/** The add row's look, for a trigger that must be its own element (a popover's). */
export const SETTINGS_ADD_ROW =
  'flex min-h-11 w-full min-w-0 items-center gap-3 ps-4 pe-3 text-start text-sm text-muted-foreground transition-colors outline-none hover:bg-foreground/3 hover:text-foreground focus-visible:bg-foreground/3 focus-visible:text-foreground disabled:pointer-events-none disabled:opacity-50'

/**
 * The last row of a list: what adds to it (Add variable, Invite, Enter a code), as a row-wide button with a plus, inside the group.
 * Never a button in the section's title row.
 */
export function SettingsAddRow({ label, onClick, disabled, children }: { label: string; onClick?: () => void; disabled?: boolean; children?: ReactNode }) {
  return (
    <button type="button" data-slot="settings-row" disabled={disabled} onClick={onClick} className={SETTINGS_ADD_ROW}>
      <PlusIcon aria-hidden className="size-4 shrink-0" />
      <span className="min-w-0 truncate">{label}</span>
      {children}
    </button>
  )
}

export interface SettingsOption<V extends string> {
  value: V
  label: string
}

/** One choice from a short list: a select as wide as its choice, never wider than an input. */
export function SettingsSelectRow<V extends string>({
  label,
  value,
  options,
  onValueChange,
  ...text
}: Omit<SettingsRowProps, 'control' | 'label'> & { label: string; value: V; options: readonly SettingsOption<V>[]; onValueChange: (value: V) => void }) {
  return (
    <SettingsRow
      {...text}
      label={label}
      control={
        <Select items={options} value={value} onValueChange={(next) => next !== null && onValueChange(next as V)}>
          <SelectTrigger size="sm" aria-label={label} className={SETTINGS_CONTROL_WIDTH}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="end">
            {options.map((o) => (
              <SelectItem key={o.value} value={o.value}>
                {o.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      }
    />
  )
}

/** A quiet choice: the current value in secondary text with a small chevron, opening a menu. A Details row's value, in a settings row. */
const MENU_VALUE =
  '-mr-1.5 flex min-w-0 shrink-0 items-center gap-1 rounded-[6px] px-1.5 py-1 text-sm text-muted-foreground outline-none hover:bg-foreground/[0.04] hover:text-foreground focus-visible:bg-foreground/[0.05] data-popup-open:text-foreground'

/** One choice from a short list, quiet: the value reads like the rows around it, with a chevron, and the list opens as a menu. */
export function SettingsMenuRow<V extends string>({
  label,
  value,
  options,
  onValueChange,
  disabled,
  ...text
}: Omit<SettingsRowProps, 'control' | 'label'> & { label: string; value: V; options: readonly SettingsOption<V>[]; onValueChange: (value: V) => void; disabled?: boolean }) {
  const current = options.find((o) => o.value === value)?.label ?? value
  return (
    <SettingsRow
      {...text}
      label={label}
      control={
        <DropdownMenu>
          <DropdownMenuTrigger disabled={disabled} render={<button type="button" aria-label={`${label}: ${current}`} className={MENU_VALUE} />}>
            <span className="truncate">{current}</span>
            <ChevronDownIcon aria-hidden className="size-3.5 shrink-0" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-40">
            <DropdownMenuRadioGroup value={value} onValueChange={(v: string) => onValueChange(v as V)}>
              {options.map((o) => (
                <DropdownMenuRadioItem key={o.value} value={o.value}>
                  {o.label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      }
    />
  )
}

/** Where something stands, for a status dot and its words. */
export type Tone = 'success' | 'running' | 'warning' | 'danger' | 'idle'

/** The words beside a status dot. Success and running read as plain text: the dot says it. */
export const TONE_TEXT: Record<Tone, string> = {
  success: '',
  running: '',
  warning: 'text-amber-700 dark:text-amber-400',
  danger: 'text-destructive',
  idle: 'text-muted-foreground',
}

/** A status dot: filled for a state, a ring for nothing yet. */
export function StatusDot({ tone }: { tone: Tone }) {
  return (
    <span
      aria-hidden
      className={cn(
        'size-2 shrink-0 rounded-full',
        tone === 'success' && 'bg-emerald-600 dark:bg-emerald-400',
        tone === 'running' && 'bg-brand',
        tone === 'warning' && 'bg-amber-600 dark:bg-amber-400',
        tone === 'danger' && 'bg-destructive',
        tone === 'idle' && 'border-[1.5px] border-muted-foreground/60',
      )}
    />
  )
}

/** A strip of facts across the top of a group: label over value, split by full hairlines. Four across, two on narrow windows. */
export function SettingsFacts({ items }: { items: { label: string; value: ReactNode; testId?: string }[] }) {
  return (
    <div className="grid grid-cols-2 md:grid-cols-4">
      {items.map((f) => (
        <div
          key={f.label}
          className="flex min-w-0 flex-col gap-1.5 border-e border-b px-4 py-3.5 text-sm [&:nth-child(2n)]:border-e-0 md:border-b-0 md:[&:nth-child(2n)]:border-e md:[&:nth-child(4n)]:border-e-0"
        >
          <span className="text-xs text-muted-foreground">{f.label}</span>
          <span data-testid={f.testId} className="flex min-w-0 items-center gap-2 truncate tabular-nums">
            {f.value}
          </span>
        </div>
      ))}
    </div>
  )
}

/**
 * A section before its data is there: the circle of dorks at the panel size (PanelLoader's 96px), centred where its rows will be, at about
 * their height (never less than the circle needs) so little moves when they land (packages/ui/README.md, "Design rules": loading is the
 * dorks, never a "Loading…" line).
 */
export function SettingsLoading({ rows = 2, title = true }: { rows?: number; title?: boolean }) {
  return (
    <div data-testid="settings-loading" className="flex min-w-0 items-center justify-center" style={{ minHeight: Math.max(LOADER_ROOM, rows * ROW_HEIGHT + (title ? 36 : 0)) }}>
      <DorkLoader size={96} label="Loading" />
    </div>
  )
}

/** A group's rows before they load, for a group whose title already shows: the dorks inside the group's surface. */
export function SettingsLoadingGroup({ rows = 2 }: { rows?: number }) {
  return (
    <div className={GROUP}>
      <SettingsLoadingRows rows={rows} />
    </div>
  )
}

/**
 * Rows still loading inside a group that is already there (a list under its heading row), centred in their room: the circle of dorks at the
 * panel size when the room is a few rows, one pulsing dork when it is a single row (a shrunk circle is never used).
 */
export function SettingsLoadingRows({ rows = 2 }: { rows?: number }) {
  return (
    <div data-testid="settings-loading-rows" className="flex items-center justify-center" style={{ minHeight: rows > 1 ? Math.max(LOADER_ROOM, rows * ROW_HEIGHT) : ROW_HEIGHT }}>
      {rows > 1 ? <DorkLoader size={96} label="Loading" /> : <DorkPulse size={18} label="Loading" />}
    </div>
  )
}

/** A whole page before its settings load: the dorks, centred in the page's column. */
export function SettingsPageLoading() {
  return <PanelLoader label="Loading" className="min-h-80" />
}

/** A row's height (`min-h-13`), for loading states that hold the rows' room. */
const ROW_HEIGHT = 52
/** The panel-size circle of dorks (96px) with room round it. */
const LOADER_ROOM = 128

/** A rows' worth of nothing loaded, in place, when a list failed to come back: said plainly instead of loading forever. */
export function SettingsLoadError({ what }: { what: string }) {
  return <SettingsRow label={`Could not load ${what}`} description="Check the connection, then open this page again." />
}

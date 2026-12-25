import { createContext, isValidElement, useCallback, useContext, useEffect, useMemo, useRef, useState, type ComponentProps, type ComponentType, type KeyboardEvent, type ReactNode } from 'react'
import { Switch as SwitchPrimitive } from '@base-ui/react/switch'
import { toast } from 'sonner'
import { ChevronDownIcon, ChevronsUpDownIcon, EllipsisIcon, LaptopIcon, MoonIcon, PlugIcon, PlusIcon, SunIcon } from '@dorks/ui/icons'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@dorks/ui/dropdown-menu'
import { cn } from '@dorks/ui/cn'
import { errorMessage } from '@dorks/client/react'
import { Button } from '@dorks/ui/button'
import { Dialog, DialogClose, DialogContent, DialogFooter } from '@dorks/ui/dialog'
import { SettingsDialogHeader } from './kit/dialog'
import { Input } from '@dorks/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@dorks/ui/select'
import { DorkLoader, DorkPulse, PanelLoader } from '@dorks/ui/dork-loader'

export { SettingsProfileRow } from './kit/profile'

/**
 * The settings kit, built on @handlemotion/settingskit's approved island-and-row design system.
 *
 * A settings page is a calm centered column (`SettingsPageShell`) over the canvas (`bg-app` in light, `bg-background` in dark),
 * composed of rounded `12px` island cards (`SettingsGroup`) with hairline borders and automatic row dividers. Pages compose these
 * semantic rows (`SettingsProfileRow`, `SettingsActionRow`, `SettingsToggleRow`, `SettingsSelectRow`, `SettingsThemeRow`,
 * `SettingsValueRow`, `SettingsButtonRow`, `SettingsAddRow`, `SettingsRowMenu`) and never restyle controls in place.
 */

export type SettingsIcon = ComponentType<{ className?: string }>

/**
 * Calm single-column settings canvas (`max-w-[540px]`): solid light-grey canvas in light mode (`bg-app`) and dark base in dark mode
 * (`bg-background`) so rounded `12px` island cards cleanly separate from the page in both themes.
 */
export function SettingsPageShell({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div data-settings-canvas className="app-main flex min-h-0 flex-1 flex-col overflow-y-auto bg-app dark:bg-background">
      <div data-tauri-drag-region className="h-12 shrink-0" />
      <div className="mx-auto flex w-full max-w-[540px] flex-auto flex-col gap-5 px-4 pb-16 has-[>[data-slot=settings-empty]]:pb-6 sm:px-6">
        <h1 className="shrink-0 px-1 text-[20px] leading-7 font-medium tracking-tight text-foreground">{title}</h1>
        {children}
      </div>
    </div>
  )
}

/** The page's stack of islands, 20px apart (SettingsKit `.sk-stack`). */
export function SettingsSections({ children }: { children: ReactNode }) {
  return <div className="flex flex-col gap-5">{children}</div>
}

/** Quiet inline header button for collection islands (`+ Add`, etc.). */
export function SettingsSectionAction({ className, ...props }: ComponentProps<'button'>) {
  return (
    <button
      type="button"
      className={cn(
        'inline-flex h-6 cursor-pointer items-center gap-1 rounded-[6px] border-0 bg-transparent px-2 text-[12px] font-normal text-muted-foreground transition-colors duration-150 select-none hover:bg-black/[0.045] hover:text-foreground dark:hover:bg-white/[0.06]',
        className,
      )}
      {...props}
    />
  )
}

/**
 * A titled island section: quiet sentence-case heading above the card, with optional count, description, header action, and footer.
 * Omit `title` for self-evident standalone islands (such as the top `SettingsProfileRow`).
 */
export function SettingsSection({
  title,
  count,
  description,
  action,
  footer,
  children,
}: {
  title?: string
  count?: number
  description?: ReactNode
  action?: ReactNode
  footer?: ReactNode
  children: ReactNode
}) {
  return (
    <section id={title ? sectionId(title) : undefined} aria-label={title} className="flex min-w-0 scroll-mt-8 flex-col gap-2">
      {(title || description || action) && (
        <div className="flex min-w-0 flex-col gap-0.5 px-1">
          <div className="flex items-center justify-between gap-2">
            {title ? (
              <h2 className="text-[13px] leading-snug font-normal text-muted-foreground">
                {title}
                {count !== undefined && <span className="ms-1.5 text-[12px] tabular-nums">{count}</span>}
              </h2>
            ) : (
              <span />
            )}
            {action}
          </div>
          {description && <p className="text-[12px] leading-snug text-pretty text-muted-foreground">{description}</p>}
        </div>
      )}
      <div className="flex min-w-0 flex-col gap-2.5">{children}</div>
      {footer && <p className="px-1 text-[12px] leading-relaxed text-pretty text-muted-foreground">{footer}</p>}
    </section>
  )
}

/** A section's anchor: `Pull request comments` → `pull-request-comments`. */
export const sectionId = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')

const GROUP =
  '@container flex min-w-0 flex-col divide-y divide-black/[0.07] overflow-hidden rounded-[12px] border border-black/[0.075] bg-surface dark:divide-white/[0.075] dark:border-white/[0.08] dark:bg-[oklch(0.255_0_0)]'

/** A rounded 12px island card containing rows split by subtle hairlines. */
export function SettingsGroup({ children, className, label }: { children: ReactNode; className?: string; label?: string }) {
  return (
    <div aria-label={label} className={cn(GROUP, className)}>
      {children}
    </div>
  )
}

/** Free content inside an island card: an explanation, a progress bar, a status notice. */
export function SettingsGroupBody({ children, className, ...props }: ComponentProps<'div'>) {
  return (
    <div className={cn('flex flex-col gap-2 px-3.5 py-3 text-[12.5px] text-pretty text-muted-foreground [&_a]:text-foreground [&_a]:underline [&_a]:underline-offset-4', className)} {...props}>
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
    if (e.key !== 'Enter' || !ctx || e.nativeEvent.isComposing || e.currentTarget.form) return
    e.preventDefault()
    void ctx.saveAll()
  }
}

const UNSAVED_TOAST = 'settings-unsaved'

/**
 * The page's Save: the app's own toast (Sonner, as styled in @dorks/ui), in the bottom-right corner while something is unsaved, with
 * Discard and Save as its buttons.
 */
export function SettingsSaveBar() {
  const state = useContext(FormsState)
  const dirty = !!state?.dirty
  const latest = useRef(state)
  latest.current = state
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
 * Focused edit or add dialog opened from a settings row (`ValueRow` Edit, `ActionRow` Manage/Connect, `SettingsAddRow`).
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

/** SettingsKit 34×34 grey icon island (`rounded-[8px]`) for rich rows. */
export function SettingsIconBadge({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex size-[34px] shrink-0 items-center justify-center overflow-hidden rounded-[8px] bg-black/[0.055] text-muted-foreground select-none pointer-events-none dark:bg-white/[0.09] [&_svg]:block [&_svg]:size-4',
        className,
      )}
    >
      {children}
    </span>
  )
}

function faviconUrlFor(rawUrl: string): string | null {
  try {
    const normalized = rawUrl.includes('://') ? rawUrl : `https://${rawUrl}`
    const { hostname } = new URL(normalized)
    if (!hostname || hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1') return null
    return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(hostname)}&sz=64`
  } catch {
    return null
  }
}

/** Renders an 18×18 web-service favicon inside `SettingsIconBadge`, falling back cleanly on error. */
export function SettingsServiceFavicon({ url, fallback }: { url: string; fallback?: ReactNode }) {
  const [failed, setFailed] = useState(false)
  const src = faviconUrlFor(url)
  useEffect(() => {
    setFailed(false)
  }, [url])
  if (!src || failed) return <>{fallback ?? <PlugIcon />}</>
  return (
    <img
      src={src}
      width={18}
      height={18}
      alt=""
      aria-hidden="true"
      draggable={false}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="block size-[18px] rounded-[4px] object-contain select-none pointer-events-none"
    />
  )
}

export type SettingsButtonTone = 'default' | 'primary' | 'danger' | 'outline' | 'destructive'

const SETTINGS_BUTTON_BASE =
  'inline-flex h-7 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-[7px] border-0 px-2.5 text-[13px] font-normal leading-none whitespace-nowrap select-none outline-none transition-[background-color,transform,opacity] duration-150 ease-out active:enabled:scale-[0.97] focus-visible:ring-2 focus-visible:ring-ring/40 disabled:pointer-events-none disabled:opacity-45'

const SETTINGS_BUTTON_TONES: Record<SettingsButtonTone, string> = {
  default: 'bg-black/[0.065] text-foreground hover:bg-black/[0.1] active:bg-black/[0.14] dark:bg-white/[0.115] dark:hover:bg-white/[0.17] dark:active:bg-white/[0.08]',
  outline: 'bg-black/[0.065] text-foreground hover:bg-black/[0.1] active:bg-black/[0.14] dark:bg-white/[0.115] dark:hover:bg-white/[0.17] dark:active:bg-white/[0.08]',
  primary: 'bg-black/[0.11] text-foreground hover:bg-black/[0.15] active:bg-black/[0.18] dark:bg-white/[0.18] dark:hover:bg-white/[0.24] dark:active:bg-white/[0.12]',
  danger: 'bg-danger text-danger-foreground hover:bg-danger-hover active:opacity-85',
  destructive: 'bg-danger text-danger-foreground hover:bg-danger-hover active:opacity-85',
}

/** Calm SettingsKit tinted-fill row button (`h-7`, soft neutral fill by default, prominent for primary, red for danger). */
export function SettingsButton({ variant = 'default', className, type = 'button', ...props }: ComponentProps<'button'> & { variant?: SettingsButtonTone }) {
  return <button type={type} className={cn(SETTINGS_BUTTON_BASE, SETTINGS_BUTTON_TONES[variant], className)} {...props} />
}

/** Where something stands, for a status dot and its words. */
export type Tone = 'success' | 'connected' | 'online' | 'running' | 'warning' | 'signing_in' | 'danger' | 'error' | 'idle'

/** The words beside a status dot. Success and running read as plain text: the dot says it. */
export const TONE_TEXT: Record<Tone, string> = {
  success: '',
  connected: '',
  online: '',
  running: '',
  warning: 'text-amber-700 dark:text-amber-400',
  signing_in: 'text-amber-700 dark:text-amber-400',
  danger: 'text-destructive',
  error: 'text-destructive',
  idle: 'text-muted-foreground',
}

/** A 6px SettingsKit status dot placed inline beside a row title. */
export function StatusDot({ tone, title }: { tone: Tone; title?: string }) {
  const ok = tone === 'success' || tone === 'connected' || tone === 'online'
  const warn = tone === 'warning' || tone === 'signing_in'
  const err = tone === 'danger' || tone === 'error'
  return (
    <span
      aria-hidden
      title={title}
      className={cn(
        'size-1.5 shrink-0 rounded-full',
        ok && 'bg-[#28a745] dark:bg-[#30d158]',
        tone === 'running' && 'bg-brand',
        warn && 'bg-[#d97706] dark:bg-[#ff9f0a]',
        err && 'bg-[#d70015] dark:bg-[#ff453a]',
        tone === 'idle' && 'bg-muted-foreground/45',
      )}
    />
  )
}

function isComponentType(value: unknown): value is SettingsIcon {
  if (typeof value === 'function') return true
  return typeof value === 'object' && value !== null && '$$typeof' in value && !isValidElement(value)
}

function renderRowIcon(icon?: SettingsIcon | ReactNode, faviconUrl?: string): ReactNode {
  if (faviconUrl) {
    const fallback = isComponentType(icon) ? <RowIconComponent icon={icon} /> : icon
    return (
      <SettingsIconBadge>
        <SettingsServiceFavicon url={faviconUrl} fallback={fallback} />
      </SettingsIconBadge>
    )
  }
  if (!icon) return null
  if (isComponentType(icon)) {
    return (
      <SettingsIconBadge>
        <RowIconComponent icon={icon} />
      </SettingsIconBadge>
    )
  }
  return <SettingsIconBadge>{icon}</SettingsIconBadge>
}

function RowIconComponent({ icon: Icon }: { icon: SettingsIcon }) {
  return <Icon className="size-4" />
}

const ROW = 'flex w-full min-w-0 items-center justify-between gap-3 px-3 py-2.5 text-start'

/** A row's optional IconBadge, label + optional inline StatusDot, and one-line subtitle. */
function RowText({
  icon,
  faviconUrl,
  label,
  description,
  error,
  status,
  statusLabel,
  htmlFor,
}: {
  icon?: SettingsIcon | ReactNode
  faviconUrl?: string
  label: ReactNode
  description?: ReactNode
  error?: string | null
  status?: Tone
  statusLabel?: string
  htmlFor?: string
}) {
  const graphic = renderRowIcon(icon, faviconUrl)
  const subtitle = error || description
  const title = <span className="block min-w-0 truncate text-[13.5px] leading-snug font-normal text-foreground">{label}</span>
  return (
    <div className="flex min-w-0 flex-1 items-center gap-3">
      {graphic}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-w-0 items-center gap-[7px]">
          {htmlFor ? (
            <label htmlFor={htmlFor} className="min-w-0 truncate">
              {title}
            </label>
          ) : (
            title
          )}
          {status && <StatusDot tone={status} title={statusLabel} />}
        </div>
        {subtitle && <div className={cn('min-w-0 truncate text-[12px] leading-snug font-normal', error ? 'text-destructive' : 'text-muted-foreground')}>{subtitle}</div>}
      </div>
    </div>
  )
}

export type SettingsRowProps = {
  icon?: SettingsIcon | ReactNode
  faviconUrl?: string
  label: ReactNode
  description?: ReactNode
  error?: string | null
  status?: Tone
  statusLabel?: string
  htmlFor?: string
  className?: string
  control?: ReactNode
}

/** The generic row: optional IconBadge + label + inline StatusDot + subtitle on the left, control on the right. */
export function SettingsRow({ control, className, ...text }: SettingsRowProps) {
  const rich = Boolean(text.icon || text.faviconUrl)
  return (
    <div data-slot="settings-row" className={cn(ROW, rich ? 'min-h-[56px]' : 'min-h-[52px]', className)}>
      <RowText {...text} />
      {control && <div className="flex min-w-0 shrink-0 items-center gap-2">{control}</div>}
    </div>
  )
}

/**
 * Control width for inputs inside rows (`w-full @md:w-56`). Selects use compact inline width by default.
 */
export const SETTINGS_CONTROL_WIDTH = 'w-full min-w-0 @md:w-56 @md:flex-none'
export const SETTINGS_INPUT = cn('h-8', SETTINGS_CONTROL_WIDTH, '[appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none')

/** A short text value edited in place (prefer `SettingsValueRow` + `SettingsDialog` in main preference islands). */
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
    <div data-slot="settings-row" className="flex min-h-[52px] w-full min-w-0 flex-col items-stretch gap-2.5 px-3 py-2.5 text-start @md:flex-row @md:items-center @md:gap-4">
      <RowText icon={icon} label={label} description={description} htmlFor={id} />
      <div className="flex min-w-0 shrink-0 items-center gap-2 @md:justify-end">
        <Input id={id} className={cn(SETTINGS_INPUT, inputClassName)} {...input} onKeyDown={input.onKeyDown ?? enter} />
      </div>
    </div>
  )
}

/** How a value reads: data, a state (Not set), a failure, or done. */
export const SETTINGS_TONE = {
  default: 'text-muted-foreground',
  muted: 'text-muted-foreground/75',
  danger: 'text-destructive',
  success: 'text-[#28a745] dark:text-[#30d158]',
} as const

/**
 * SettingsKit ValueRow: label on the left, muted value beside it, and an optional Edit button that opens a focused dialog.
 */
export function SettingsValueRow({
  value,
  placeholder = 'Not set',
  mono,
  tone = 'default',
  actionLabel = 'Edit',
  onEdit,
  disabled,
  valueTestId,
  ...text
}: Omit<SettingsRowProps, 'control'> & {
  value?: ReactNode
  placeholder?: string
  mono?: boolean
  tone?: keyof typeof SETTINGS_TONE
  actionLabel?: string
  onEdit?: () => void
  disabled?: boolean
  valueTestId?: string
}) {
  const empty = value === null || value === undefined || value === ''
  const shown = empty ? placeholder : value
  return (
    <SettingsRow
      {...text}
      control={
        <div className="flex min-w-0 items-center gap-2.5">
          <span data-testid={valueTestId} className={cn('max-w-60 truncate text-[13px] tabular-nums', mono && 'font-mono text-xs', empty ? 'text-muted-foreground/65' : SETTINGS_TONE[tone])}>
            {shown}
          </span>
          {onEdit && (
            <SettingsButton aria-label={typeof text.label === 'string' ? `${actionLabel} ${text.label.toLowerCase()}` : actionLabel} disabled={disabled} onClick={onEdit}>
              {actionLabel}
            </SettingsButton>
          )}
        </div>
      }
    />
  )
}

export type SettingsRowMenuItem =
  | {
      type?: 'item'
      id?: string
      label: string
      /** Outlined/line icon (14px) shown before the label. Every 3-dot overflow menu item should include one. */
      icon?: ReactNode
      tone?: 'default' | 'danger'
      disabled?: boolean
      onSelect: () => void
    }
  | {
      type: 'separator'
      id?: string
    }

/** SettingsKit 3-dot overflow menu wired to @dorks/ui DropdownMenu. Every item includes a 14px outlined icon. */
export function SettingsRowMenu({ ariaLabel, items, disabled }: { ariaLabel: string; items: SettingsRowMenuItem[]; disabled?: boolean }) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger
        disabled={disabled}
        render={
          <button
            type="button"
            aria-label={ariaLabel}
            className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-[7px] border-0 bg-transparent text-muted-foreground transition-colors duration-150 outline-none hover:bg-black/[0.065] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 disabled:pointer-events-none disabled:opacity-45 data-[popup-open]:bg-black/[0.065] data-[popup-open]:text-foreground dark:hover:bg-white/[0.115] dark:data-[popup-open]:bg-white/[0.115]"
          />
        }
      >
        <EllipsisIcon className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-44">
        {items.map((item, idx) =>
          item.type === 'separator' ? (
            <DropdownMenuSeparator key={item.id ?? `sep-${idx}`} />
          ) : (
            <DropdownMenuItem key={item.id ?? item.label} disabled={item.disabled} variant={item.tone === 'danger' ? 'destructive' : 'default'} onClick={item.onSelect}>
              {item.icon}
              <span>{item.label}</span>
            </DropdownMenuItem>
          ),
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/**
 * A row whose control is one action; `submit` makes it submit the form it sits in (`SettingsFormGroup`).
 */
export function SettingsButtonRow({
  actionLabel,
  actionAriaLabel,
  onAction,
  submit,
  disabled,
  variant = 'outline',
  ...text
}: Omit<SettingsRowProps, 'control'> & {
  actionLabel: string
  actionAriaLabel?: string
  onAction?: () => void
  submit?: boolean
  disabled?: boolean
  variant?: 'outline' | 'default' | 'destructive' | 'primary' | 'danger'
}) {
  const tone: SettingsButtonTone = variant === 'destructive' || variant === 'danger' ? 'danger' : variant === 'default' || variant === 'primary' ? 'primary' : 'default'
  return (
    <SettingsRow
      {...text}
      control={
        <SettingsButton type={submit ? 'submit' : 'button'} variant={tone} aria-label={actionAriaLabel} disabled={disabled} onClick={onAction}>
          {actionLabel}
        </SettingsButton>
      }
    />
  )
}

/**
 * SettingsKit ActionRow: 56px rich row with 34×34 IconBadge (or faviconUrl), inline StatusDot beside title, 1-line subtitle,
 * and a calm primary button and/or 3-dot RowMenu on the right.
 */
export function SettingsActionRow({
  actionLabel,
  actionAriaLabel,
  actionVariant = 'default',
  actionDisabled,
  onAction,
  menuItems,
  menuAriaLabel,
  trailing,
  ...row
}: Omit<SettingsRowProps, 'control'> & {
  actionLabel?: string
  actionAriaLabel?: string
  actionVariant?: SettingsButtonTone
  actionDisabled?: boolean
  onAction?: () => void
  menuItems?: SettingsRowMenuItem[]
  menuAriaLabel?: string
  trailing?: ReactNode
}) {
  const control = trailing ?? (
    <>
      {actionLabel && onAction && (
        <SettingsButton variant={actionVariant} aria-label={actionAriaLabel} disabled={actionDisabled} onClick={onAction}>
          {actionLabel}
        </SettingsButton>
      )}
      {menuItems && menuItems.length > 0 && <SettingsRowMenu ariaLabel={menuAriaLabel ?? (typeof row.label === 'string' ? `Options for ${row.label}` : 'Row options')} items={menuItems} />}
    </>
  )
  return <SettingsRow {...row} control={control} />
}

/** SettingsKit crisp 34×20 toggle switch (green active state, round white thumb, built on Base UI Switch). */
export function SettingsToggleSwitch({
  id,
  checked,
  onCheckedChange,
  ariaLabel,
  disabled = false,
}: {
  id?: string
  checked: boolean
  onCheckedChange: (next: boolean) => void
  ariaLabel?: string
  disabled?: boolean
}) {
  return (
    <SwitchPrimitive.Root
      id={id}
      checked={checked}
      disabled={disabled}
      aria-label={ariaLabel}
      onCheckedChange={onCheckedChange}
      className="relative inline-flex h-5 w-[34px] shrink-0 cursor-pointer items-center rounded-full border-0 bg-black/[0.14] p-0.5 transition-colors duration-150 ease-out outline-none focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:cursor-not-allowed disabled:opacity-45 data-checked:bg-[#28a745] dark:bg-white/[0.18] dark:data-checked:bg-[#30d158]"
    >
      <SwitchPrimitive.Thumb className="pointer-events-none block size-4 translate-x-0 rounded-full bg-white transition-transform duration-150 ease-out data-checked:translate-x-[14px]" />
    </SwitchPrimitive.Root>
  )
}

/** SettingsKit ToggleRow: auto-saving boolean switch row. */
export function SettingsToggleRow({
  id,
  checked,
  onCheckedChange,
  disabled,
  ariaLabel,
  ...text
}: Omit<SettingsRowProps, 'control' | 'htmlFor'> & {
  id?: string
  checked: boolean
  onCheckedChange: (next: boolean) => void
  disabled?: boolean
  ariaLabel?: string
}) {
  return (
    <SettingsRow
      {...text}
      htmlFor={id}
      control={
        <SettingsToggleSwitch id={id} checked={checked} disabled={disabled} ariaLabel={ariaLabel ?? (typeof text.label === 'string' ? text.label : undefined)} onCheckedChange={onCheckedChange} />
      }
    />
  )
}

/** The add row's look, for a trigger that must be its own element (a popover's). */
export const SETTINGS_ADD_ROW =
  'group flex min-h-[48px] w-full min-w-0 cursor-pointer items-center gap-3 px-3 text-start text-[13.5px] font-normal text-muted-foreground transition-colors duration-150 outline-none hover:bg-black/[0.045] hover:text-foreground focus-visible:bg-black/[0.045] focus-visible:text-foreground disabled:pointer-events-none disabled:opacity-50 dark:hover:bg-white/[0.055] dark:focus-visible:bg-white/[0.055]'

/**
 * The last row of a list: what adds to it (Add a variable, Invite someone, Enter an invitation code), with a quiet dashed icon badge.
 */
export function SettingsAddRow({ label, onClick, disabled, children }: { label: string; onClick?: () => void; disabled?: boolean; children?: ReactNode }) {
  return (
    <button type="button" data-slot="settings-row" disabled={disabled} onClick={onClick} className={SETTINGS_ADD_ROW}>
      <span
        aria-hidden
        className="inline-flex size-[30px] shrink-0 items-center justify-center rounded-[8px] border border-dashed border-black/[0.14] text-muted-foreground transition-colors group-hover:text-foreground dark:border-white/[0.16]"
      >
        <PlusIcon className="size-3.5" />
      </span>
      <span className="min-w-0 truncate">{label}</span>
      {children}
    </button>
  )
}

export interface SettingsOption<V extends string> {
  value: V
  label: string
  icon?: ReactNode
}

/**
 * SettingsKit InlineSelect row: quiet text + chevron grabber on the right (transparent at rest, tinted pill on hover/open).
 * Options stay text-only unless each option represents a distinct visual mode (like Theme).
 */
export function SettingsSelectRow<V extends string>({
  label,
  value,
  options,
  onValueChange,
  disabled,
  ...text
}: Omit<SettingsRowProps, 'control' | 'label'> & { label: string; value: V; options: readonly SettingsOption<V>[]; onValueChange: (value: V) => void; disabled?: boolean }) {
  const current = options.find((o) => o.value === value) ?? options[0]
  return (
    <SettingsRow
      {...text}
      label={label}
      control={
        <Select items={options} value={value} disabled={disabled} onValueChange={(next) => next !== null && onValueChange(next as V)}>
          <SelectTrigger
            size="sm"
            aria-label={label}
            className="h-7 w-auto gap-1.5 rounded-[7px] border-0 bg-transparent pr-1.5 pl-2.5 text-[13px] font-normal text-foreground transition-colors duration-150 hover:bg-black/[0.065] data-[popup-open]:bg-black/[0.065] dark:bg-transparent dark:hover:bg-white/[0.115] dark:data-[popup-open]:bg-white/[0.115] [&>svg:last-child]:hidden"
          >
            {current?.icon && <span className="inline-flex shrink-0 items-center text-muted-foreground [&_svg]:size-3.5">{current.icon}</span>}
            <SelectValue />
            <ChevronsUpDownIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          </SelectTrigger>
          <SelectContent align="end" className="min-w-36">
            {options.map((o) => (
              <SelectItem key={o.value} value={o.value}>
                <span className="inline-flex items-center gap-2">
                  {o.icon && <span className="inline-flex shrink-0 items-center text-muted-foreground [&_svg]:size-3.5">{o.icon}</span>}
                  <span>{o.label}</span>
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      }
    />
  )
}

export type ThemeChoice = 'system' | 'dark' | 'light'

const THEME_OPTIONS: readonly SettingsOption<ThemeChoice>[] = [
  { value: 'system', label: 'System', icon: <LaptopIcon /> },
  { value: 'dark', label: 'Dark', icon: <MoonIcon /> },
  { value: 'light', label: 'Light', icon: <SunIcon /> },
]

/** SettingsKit ThemeRow: color scheme selector with System / Dark / Light visual mode icons. */
export function SettingsThemeRow({ label = 'Theme', description, value, onValueChange }: { label?: string; description?: ReactNode; value: ThemeChoice; onValueChange: (next: ThemeChoice) => void }) {
  return <SettingsSelectRow label={label} description={description} value={value} options={THEME_OPTIONS} onValueChange={onValueChange} />
}

/** A quiet choice: the current value in secondary text with a small chevron, opening a menu. */
const MENU_VALUE =
  '-mr-1.5 flex min-w-0 shrink-0 cursor-pointer items-center gap-1 rounded-[7px] px-2 py-1 text-[13px] font-normal text-muted-foreground outline-none hover:bg-black/[0.065] hover:text-foreground focus-visible:bg-black/[0.065] data-popup-open:bg-black/[0.065] data-popup-open:text-foreground dark:hover:bg-white/[0.115] dark:data-popup-open:bg-white/[0.115]'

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

/** A strip of facts across the top of a group: label over value, split by full hairlines. Four across, two on narrow windows. */
export function SettingsFacts({ items }: { items: { label: string; value: ReactNode; testId?: string }[] }) {
  return (
    <div className="grid grid-cols-2 md:grid-cols-4">
      {items.map((f) => (
        <div
          key={f.label}
          className="flex min-w-0 flex-col gap-1.5 border-e border-b px-3.5 py-3 text-[13px] [&:nth-child(2n)]:border-e-0 md:border-b-0 md:[&:nth-child(2n)]:border-e md:[&:nth-child(4n)]:border-e-0"
        >
          <span className="text-[12px] text-muted-foreground">{f.label}</span>
          <span data-testid={f.testId} className="flex min-w-0 items-center gap-2 truncate tabular-nums">
            {f.value}
          </span>
        </div>
      ))}
    </div>
  )
}

/** A section before its data is there: the circle of dorks at the panel size, centred where its rows will be. */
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

/** Rows still loading inside a group that is already there. */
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

const ROW_HEIGHT = 52
const LOADER_ROOM = 128

/** A rows' worth of nothing loaded, in place, when a list failed to come back. */
export function SettingsLoadError({ what }: { what: string }) {
  return <SettingsRow label={`Could not load ${what}`} error="Check the connection, then open this page again." />
}

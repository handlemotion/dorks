import { useEffect, useState, type ReactNode } from 'react'
import { ArrowUpRightIcon, GaugeIcon, RefreshCwIcon, ServerIcon, SmartphoneIcon } from '@dorks/ui/icons'
import { Logo, LOGOS } from '@dorks/ui/logo'
import {
  computeSessionForecast,
  computeUsagePace,
  formatCountdown,
  formatPaceDetail,
  formatUpdatedAgo,
  MONTHLY_WINDOW_MINUTES,
  SESSION_WINDOW_MINUTES,
  WEEKLY_WINDOW_MINUTES,
  type ProviderUsageSnapshot,
  type UsageWindow,
} from '@dorks/shared'
import { useDorksClient, useUsage } from '@dorks/client/react'
import type { Usage } from '@dorks/client'
import { cn } from '@dorks/ui/cn'
import { MENU_POPUP_CLASS } from '@dorks/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@dorks/ui/popover'
import { InputGroupButton } from '@dorks/ui/input-group'
import { useErrorToast } from '../lib/errorToast'
import { AppleLogo } from './OsLogos'
import { SIDEBAR_ICON_BUTTON } from './sidebarChrome'
import { Tip } from './Tip'
import type { AgentProvider } from './ChatComposer'

const dayTime = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
const shortDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })
const hours = (h: number) => (h < 10 ? h.toFixed(1) : Math.round(h).toString())
const dollars = new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' })
const clamp = (n: number) => Math.min(Math.max(Number.isFinite(n) ? n : 0, 0), 1)
const pct = (used: number) => `${Math.round(clamp(used) * 100)}%`
const leftPct = (used: number) => Math.round(clamp(1 - clamp(used)) * 100)

const CLAUDE_USAGE_URL = 'https://claude.ai/settings/usage'
const BOAT_USAGE_URL = 'https://boat.dev/dashboard'

type TabId = 'claude' | 'google' | 'compute'

/** One limit as shown: a label, share used (0..1), optional reset timestamp and window length for depletion pacing. */
export type Limit = {
  label: string
  used: number
  resetsAt?: number
  windowMinutes?: number
  resetNoun?: 'reset' | 'renewal'
  note?: string
  detail?: string
  title?: string
  warn?: boolean
  /** Period divider positions (0..1 from left, representing remaining-time boundaries). */
  ticks?: number[]
  /** Compact inline forecast shown when lasting (e.g. "~6.3 sessions"). */
  compactForecast?: string
  /** Full forecast text for the hover tooltip. */
  forecast?: string
}

const WEEKLY_TICKS = [1 / 7, 2 / 7, 3 / 7, 4 / 7, 5 / 7, 6 / 7]
const SESSION_TICKS = [0.2, 0.4, 0.6, 0.8]
const MONTHLY_TICKS = [0.25, 0.5, 0.75]

const PLAN_KEY: Partial<Record<AgentProvider, 'claude' | 'google'>> = {
  claude: 'claude',
  pi: 'claude',
  antigravity: 'google',
}

function allWindows(snap: ProviderUsageSnapshot | undefined): UsageWindow[] {
  if (!snap) return []
  const list: UsageWindow[] = []
  if (snap.session) list.push(snap.session)
  if (snap.weekly) list.push(snap.weekly)
  for (const g of snap.extra ?? []) {
    if (g.session) list.push(g.session)
    if (g.weekly) list.push(g.weekly)
  }
  return list
}

function maxUsedOf(snap: ProviderUsageSnapshot | undefined): number | undefined {
  const wins = allWindows(snap)
  if (!wins.length) return undefined
  return Math.max(...wins.map((w) => clamp(w.used)))
}

function hasCompute(usage: Usage): boolean {
  const runtimes = usage.runtimes?.kinds.some((k) => k.billing || k.minutes > 0) ?? false
  return !!usage.cloud || runtimes
}

function computeMaxUsed(usage: Usage): number | undefined {
  const values: number[] = []
  if (usage.cloud?.blocked) values.push(1)
  if (usage.cloud?.usedHours !== undefined && usage.cloud.includedHours) {
    values.push(clamp(usage.cloud.usedHours / usage.cloud.includedHours))
  }
  for (const k of usage.runtimes?.kinds ?? []) {
    if ((k.billing || k.minutes > 0) && k.caps.monthlyMinutes > 0) {
      values.push(clamp(k.minutes / k.caps.monthlyMinutes))
    }
  }
  return values.length ? Math.max(...values) : undefined
}

/** Whether any window across the snapshot is burning faster than linear pace and projected to run out before reset. */
function hasDeficitAlert(snap: ProviderUsageSnapshot | undefined, now: number): boolean {
  for (const w of allWindows(snap)) {
    if (w.used >= 0.9) return true
    const pace = computeUsagePace(w, now, w.windowMinutes ?? WEEKLY_WINDOW_MINUTES)
    if (pace && !pace.willLastToReset && pace.deltaPercent > 12) return true
  }
  return false
}

/** Whether any subscription or compute limit has data or is connected. */
export function hasAnyUsage(usage: Usage | undefined): boolean {
  if (!usage) return false
  return !!(usage.claude || usage.google || usage.connected?.claude || usage.connected?.google || hasCompute(usage))
}

/** The fullest limit's share used (0..1) for a provider (or across all connected subscriptions when omitted). */
export function fullestUsed(usage: Usage, provider?: AgentProvider): number | undefined {
  const key = provider ? PLAN_KEY[provider] : undefined
  const values: number[] = []
  if (key) {
    const m = maxUsedOf(usage[key])
    if (m !== undefined) values.push(m)
  } else {
    const c = maxUsedOf(usage.claude)
    const g = maxUsedOf(usage.google)
    if (c !== undefined) values.push(c)
    if (g !== undefined) values.push(g)
  }
  const comp = computeMaxUsed(usage)
  if (comp !== undefined) values.push(comp)
  if (!values.length) return undefined
  return Math.max(...values)
}

export const usedPercent = pct

function defaultTabFor(usage: Usage, provider?: AgentProvider): TabId {
  const preferred = provider ? PLAN_KEY[provider] : undefined
  const hasClaude = !!(usage.claude || usage.connected?.claude)
  const hasGoogle = !!(usage.google || usage.connected?.google)
  if (preferred === 'google' && hasGoogle) return 'google'
  if (preferred === 'claude' && hasClaude) return 'claude'
  if (hasClaude) return 'claude'
  if (hasGoogle) return 'google'
  return 'compute'
}

/** Month end (1st of next month UTC) from the UTC month start `since`. */
function monthEndFrom(since: number): { end: number; minutes: number } {
  const d = new Date(since)
  const end = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)
  return { end, minutes: Math.round((end - since) / 60_000) }
}

function windowToLimit(label: string, w: UsageWindow, kind: 'session' | 'weekly', now: number, burn: { medianWeeklyPercentPerWindow: number; sampleCount: number } | null): Limit {
  const windowMinutes = w.windowMinutes ?? (kind === 'session' ? SESSION_WINDOW_MINUTES : WEEKLY_WINDOW_MINUTES)
  const forecast = kind === 'weekly' ? computeSessionForecast(w, burn, now) : null
  const compactForecast =
    forecast?.estimatedSessionQuotasLeft != null
      ? `~${Number.isInteger(forecast.estimatedSessionQuotasLeft) ? forecast.estimatedSessionQuotasLeft : forecast.estimatedSessionQuotasLeft.toFixed(1)} sessions`
      : undefined
  return {
    label,
    used: w.used,
    resetsAt: w.resetsAt,
    windowMinutes,
    resetNoun: 'reset',
    ticks: kind === 'session' ? SESSION_TICKS : WEEKLY_TICKS,
    ...(compactForecast ? { compactForecast } : {}),
    ...(forecast ? { forecast: forecast.text } : {}),
  }
}

export function UsageMenu({ provider }: { provider: AgentProvider }) {
  const usage = useUsage()
  return usage ? <UsageMenuView usage={usage} provider={provider} /> : null
}

/**
 * Compact composer button opening the usage popover focused on this worker's provider.
 */
export function UsageMenuView({ usage, provider }: { usage: Usage; provider: AgentProvider }) {
  const ring = fullestUsed(usage, provider)
  if (ring === undefined) return null
  const label = `Usage: ${leftPct(ring)}% left on tightest limit`
  return (
    <Popover>
      <PopoverTrigger
        render={
          <InputGroupButton
            size="icon-sm"
            variant="ghost"
            aria-label={label}
            title={label}
            className={cn(
              '-ml-1 h-7 w-auto shrink-0 px-1.5 text-xs tabular-nums hover:text-foreground data-popup-open:bg-foreground/[0.07]',
              ring >= 0.9 ? 'text-destructive' : 'text-muted-foreground',
            )}
          />
        }
      >
        {pct(ring)}
      </PopoverTrigger>
      <PopoverContent align="end" className={`${MENU_POPUP_CLASS} w-[376px] gap-0 p-0 text-sm ring-0`}>
        <UsageSections usage={usage} provider={provider} />
      </PopoverContent>
    </Popover>
  )
}

/**
 * Direct 1-click Usage Menu button for the sidebar footer: shows a quiet gauge icon with a subtle status dot when any
 * subscription is running low or in severe deficit, and opens the full CodexBar-style Usage Menu popover.
 */
export function UsageFooterButton({ usage }: { usage?: Usage }) {
  if (!usage || !hasAnyUsage(usage)) return null
  const now = Date.now()
  const alert = hasDeficitAlert(usage.claude, now) || hasDeficitAlert(usage.google, now) || !!usage.cloud?.blocked
  const tightest = fullestUsed(usage)
  const tip = tightest !== undefined ? `Usage · ${leftPct(tightest)}% left` : 'Usage'
  return (
    <Popover>
      <Tip side="top" label={tip}>
        <PopoverTrigger
          aria-label="Usage"
          data-testid="usage-menu-trigger"
          className={cn(
            SIDEBAR_ICON_BUTTON,
            'relative flex shrink-0 cursor-pointer items-center justify-center outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring data-popup-open:bg-(--app-sidebar-hover) data-popup-open:text-foreground',
          )}
        >
          <GaugeIcon aria-hidden />
          {alert && <span aria-hidden className="absolute top-1 right-1 size-1.5 rounded-full bg-[var(--toast-error)]" />}
        </PopoverTrigger>
      </Tip>
      <PopoverContent side="top" align="end" sideOffset={6} className={`${MENU_POPUP_CLASS} w-[376px] gap-0 p-0 text-sm ring-0`}>
        <UsageSections usage={usage} />
      </PopoverContent>
    </Popover>
  )
}

/**
 * The Usage Menu body: provider tabs (Claude, Antigravity, Compute) with at-a-glance remaining percentages,
 * updated timestamp + plan badge + live refresh, and CodexBar-style depletion bars showing pace across time
 * and whether your quota will last until reset/renewal.
 */
export function UsageSections({ usage, provider }: { usage: Usage; provider?: AgentProvider }) {
  const client = useDorksClient()
  const [now, setNow] = useState(() => Date.now())
  const [refreshing, setRefreshing] = useState(false)
  useErrorToast(usage.cloud?.blocked)

  // Keep relative timestamps ("Updated 4m ago") and countdowns fresh while the menu stays open.
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(id)
  }, [])

  const tabs: { id: TabId; label: string; icon: ReactNode; used?: number; alert?: boolean }[] = []
  if (usage.claude || usage.connected?.claude) {
    tabs.push({
      id: 'claude',
      label: 'Claude',
      icon: <Logo {...LOGOS.claude} className="size-3.5 shrink-0" />,
      used: maxUsedOf(usage.claude),
      alert: hasDeficitAlert(usage.claude, now),
    })
  }
  if (usage.google || usage.connected?.google) {
    tabs.push({
      id: 'google',
      label: 'Antigravity',
      icon: <Logo {...LOGOS.antigravity} className="size-3.5 shrink-0" />,
      used: maxUsedOf(usage.google),
      alert: hasDeficitAlert(usage.google, now),
    })
  }
  if (hasCompute(usage)) {
    tabs.push({
      id: 'compute',
      label: 'Compute',
      icon: <ServerIcon className="size-3.5 shrink-0 text-muted-foreground" />,
      used: computeMaxUsed(usage),
      alert: !!usage.cloud?.blocked,
    })
  }

  const [selected, setSelected] = useState<TabId>(() => defaultTabFor(usage, provider))
  const activeTab = tabs.some((t) => t.id === selected) ? selected : (tabs[0]?.id ?? 'claude')

  const onRefresh = async () => {
    if (refreshing) return
    setRefreshing(true)
    try {
      await client.refreshUsage(true)
      setNow(Date.now())
    } catch {
      // Keep last known reading on transient error.
    } finally {
      setRefreshing(false)
    }
  }

  return (
    <div className="flex flex-col" data-testid="usage-menu">
      {tabs.length > 1 && (
        <div role="tablist" aria-label="Usage providers" className="flex items-center gap-1 border-b border-border bg-foreground/[0.03] p-1.5">
          {tabs.map((t) => {
            const active = t.id === activeTab
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`usage-tab-${t.id}`}
                onClick={() => setSelected(t.id)}
                className={cn(
                  'flex flex-auto cursor-pointer items-center justify-center gap-1 rounded-[6px] px-2 py-1 text-xs whitespace-nowrap outline-none transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
                  active ? 'bg-popover font-medium text-foreground ring-1 ring-border dark:bg-foreground/[0.09]' : 'text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground',
                )}
              >
                {t.icon}
                <span className="truncate">{t.label}</span>
                {t.used !== undefined && (
                  <span className={cn('shrink-0 tabular-nums', t.alert ? 'text-[var(--toast-error)]' : active ? 'text-muted-foreground' : 'text-muted-foreground/80')}>{leftPct(t.used)}%</span>
                )}
              </button>
            )
          })}
        </div>
      )}

      {activeTab === 'claude' && (
        <ProviderPanel
          name="Claude"
          snapshot={usage.claude}
          href={CLAUDE_USAGE_URL}
          emptyHint="Limits update automatically as your Claude workers run."
          now={now}
          refreshing={refreshing}
          onRefresh={onRefresh}
        />
      )}

      {activeTab === 'google' && (
        <ProviderPanel
          name="Antigravity"
          primaryGroupLabel="Gemini"
          snapshot={usage.google}
          emptyHint="Press refresh or run an Antigravity worker to read Google AI quotas."
          now={now}
          refreshing={refreshing}
          onRefresh={onRefresh}
        />
      )}

      {activeTab === 'compute' && <ComputePanel usage={usage} now={now} refreshing={refreshing} onRefresh={onRefresh} />}
    </div>
  )
}

function ProviderPanel({
  name,
  primaryGroupLabel,
  snapshot,
  href,
  emptyHint,
  now,
  refreshing,
  onRefresh,
}: {
  name: string
  primaryGroupLabel?: string
  snapshot?: ProviderUsageSnapshot
  href?: string
  emptyHint: string
  now: number
  refreshing: boolean
  onRefresh: () => void
}) {
  const burn = snapshot?.sessionBurnWeeklyPct && snapshot.sessionBurnSamples ? { medianWeeklyPercentPerWindow: snapshot.sessionBurnWeeklyPct, sampleCount: snapshot.sessionBurnSamples } : null

  const primaryLimits: Limit[] = []
  if (snapshot?.session) primaryLimits.push(windowToLimit('5-hour', snapshot.session, 'session', now, burn))
  if (snapshot?.weekly) primaryLimits.push(windowToLimit('Weekly', snapshot.weekly, 'weekly', now, burn))

  return (
    <div className="flex flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-border px-3.5 py-2">
        <span className="truncate text-xs text-muted-foreground tabular-nums">{snapshot?.updatedAt ? formatUpdatedAgo(snapshot.updatedAt, now) : `${name} subscription`}</span>
        <div className="flex shrink-0 items-center gap-1.5">
          {snapshot?.plan && <span className="rounded-[4px] bg-foreground/[0.05] px-1.5 py-0.5 text-xs text-muted-foreground">{snapshot.plan}</span>}
          <button
            type="button"
            onClick={onRefresh}
            disabled={refreshing}
            aria-label={`Refresh ${name} usage`}
            title="Refresh usage"
            className="flex size-6 cursor-pointer items-center justify-center rounded-[6px] text-muted-foreground outline-none hover:bg-foreground/[0.04] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
          >
            <RefreshCwIcon className={cn('size-3.5', refreshing && 'animate-spin')} />
          </button>
          {href && (
            <a
              href={href}
              target="_blank"
              rel="noreferrer"
              aria-label={`Open ${name} usage`}
              title={`${name} usage`}
              className="-mr-1 flex size-6 items-center justify-center rounded-[6px] text-muted-foreground outline-none hover:bg-foreground/[0.04] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
              <ArrowUpRightIcon className="size-3.5" />
            </a>
          )}
        </div>
      </div>

      {primaryLimits.length > 0 ? (
        <section aria-label={primaryGroupLabel ?? name} className="flex flex-col gap-3 px-3.5 py-3">
          {primaryGroupLabel && <span className="text-xs font-medium text-muted-foreground">{primaryGroupLabel}</span>}
          {primaryLimits.map((l) => (
            <DepletionBar key={l.label} limit={l} now={now} />
          ))}
        </section>
      ) : (
        <div className="px-3.5 py-4 text-xs text-muted-foreground">{emptyHint}</div>
      )}

      {snapshot?.extra?.map((group) => {
        const groupLimits: Limit[] = []
        if (group.session) groupLimits.push(windowToLimit('5-hour', group.session, 'session', now, null))
        if (group.weekly) groupLimits.push(windowToLimit('Weekly', group.weekly, 'weekly', now, null))
        if (!groupLimits.length) return null
        return (
          <section key={group.id} aria-label={group.label} className="flex flex-col gap-3 border-t border-border px-3.5 py-3">
            <span className="text-xs font-medium text-muted-foreground">{group.label}</span>
            {groupLimits.map((l) => (
              <DepletionBar key={`${group.id}-${l.label}`} limit={l} now={now} />
            ))}
          </section>
        )
      })}
    </div>
  )
}

const RUNTIME_TITLES = { mac: 'Mac Workers', simulator: 'iOS Simulators' } as const
const RUNTIME_ICONS = { mac: AppleLogo, simulator: SmartphoneIcon } as const

function boatSummary(cloud: NonNullable<Usage['cloud']>): string | null {
  const parts = [
    cloud.sandboxes && `${cloud.sandboxes.used}/${cloud.sandboxes.limit} sandboxes`,
    cloud.startsDay ? `${cloud.startsDay.used}/${cloud.startsDay.limit} today` : cloud.startsHour && `${cloud.startsHour.used}/${cloud.startsHour.limit} hr`,
    cloud.walletDollars !== undefined && dollars.format(cloud.walletDollars),
  ].filter(Boolean)
  return parts.length ? parts.join(' · ') : null
}

function ComputePanel({ usage, now, refreshing, onRefresh }: { usage: Usage; now: number; refreshing: boolean; onRefresh: () => void }) {
  const cloud = usage.cloud
  const machine: Limit | undefined =
    cloud?.usedHours !== undefined && cloud.includedHours
      ? {
          label: 'Machine time',
          used: cloud.usedHours / cloud.includedHours,
          resetsAt: cloud.periodEnd,
          windowMinutes: MONTHLY_WINDOW_MINUTES,
          resetNoun: 'renewal',
          ticks: MONTHLY_TICKS,
          detail: `${hours(cloud.usedHours)}/${hours(cloud.includedHours)}h`,
          title: `${hours(cloud.usedHours)} of ${hours(cloud.includedHours)} hours used${cloud.periodEnd ? ` · Renews ${shortDate.format(cloud.periodEnd)}` : ''}`,
        }
      : undefined
  const kinds = usage.runtimes?.kinds.filter((k) => k.billing || k.minutes > 0) ?? []
  const runtimeWindow = usage.runtimes ? monthEndFrom(usage.runtimes.since) : undefined
  const summary = cloud ? boatSummary(cloud) : null

  return (
    <div className="flex flex-col">
      {cloud && (
        <section aria-label="Boat" className="flex flex-col gap-3 px-3.5 py-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-muted-foreground">Boat</span>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={onRefresh}
                disabled={refreshing}
                aria-label="Refresh compute usage"
                title="Refresh usage"
                className="flex size-6 cursor-pointer items-center justify-center rounded-[6px] text-muted-foreground outline-none hover:bg-foreground/[0.04] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
              >
                <RefreshCwIcon className={cn('size-3.5', refreshing && 'animate-spin')} />
              </button>
              <a
                href={BOAT_USAGE_URL}
                target="_blank"
                rel="noreferrer"
                aria-label="Open Boat usage"
                title="Boat usage"
                className="-mr-1 flex size-6 items-center justify-center rounded-[6px] text-muted-foreground outline-none hover:bg-foreground/[0.04] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              >
                <ArrowUpRightIcon className="size-3.5" />
              </a>
            </div>
          </div>
          {cloud.blocked && (
            <p role="alert" className="text-xs text-[var(--toast-error)]">
              {cloud.blocked}
            </p>
          )}
          {machine && <DepletionBar limit={machine} now={now} />}
          {summary && <span className="text-xs text-muted-foreground tabular-nums">{summary}</span>}
        </section>
      )}

      {kinds.map((k, i) => {
        const Icon = RUNTIME_ICONS[k.kind]
        return (
          <section key={k.kind} aria-label={RUNTIME_TITLES[k.kind]} className={cn('flex flex-col gap-3 px-3.5 py-3', (cloud || i > 0) && 'border-t border-border')}>
            <div className="flex items-center justify-between gap-2">
              <span className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <Icon className="size-3.5 shrink-0" />
                <span className="truncate">{RUNTIME_TITLES[k.kind]}</span>
              </span>
              {k.active.length > 0 && (
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                  {k.active.length}/{k.caps.concurrent} active
                </span>
              )}
            </div>
            {k.caps.monthlyMinutes > 0 ? (
              <DepletionBar
                limit={{
                  label: 'Monthly cap',
                  used: k.minutes / k.caps.monthlyMinutes,
                  resetsAt: runtimeWindow?.end,
                  windowMinutes: runtimeWindow?.minutes,
                  resetNoun: 'renewal',
                  ticks: MONTHLY_TICKS,
                  detail: `${k.minutes}/${k.caps.monthlyMinutes}m`,
                  title: `${k.minutes} of ${k.caps.monthlyMinutes} minutes used (${dollars.format(k.usd)})`,
                }}
                now={now}
              />
            ) : (
              <Row label="This month" value={`${k.minutes} min · ${dollars.format(k.usd)}`} />
            )}
          </section>
        )
      })}
    </div>
  )
}

function paceMarkerColor(tone: 'reserve' | 'on_track' | 'warning' | 'deficit'): string {
  switch (tone) {
    case 'reserve':
    case 'on_track':
      return 'bg-[var(--toast-success)]'
    case 'warning':
      return 'bg-[var(--toast-warning)]'
    case 'deficit':
      return 'bg-[var(--toast-error)]'
  }
}

function fillColor(used: number, tone: 'reserve' | 'on_track' | 'warning' | 'deficit' | null, warn?: boolean): string {
  if (used >= 0.9 || warn) return 'bg-destructive'
  if (tone === 'deficit') return 'bg-[var(--toast-error)]'
  if (tone === 'warning') return 'bg-[var(--toast-warning)]'
  return 'bg-brand'
}

function resetLabelFor(limit: Limit, now: number): string | undefined {
  if (limit.note) return limit.note
  if (!limit.resetsAt || limit.resetsAt <= now) return undefined
  return `${limit.resetNoun === 'renewal' ? 'Renews' : 'Resets'} ${formatCountdown(limit.resetsAt - now)}`
}

function resetTitleFor(limit: Limit): string | undefined {
  if (!limit.resetsAt) return undefined
  return `${limit.resetNoun === 'renewal' ? 'Renews' : 'Resets'} ${dayTime.format(limit.resetsAt)}`
}

function compactPaceLabel(pace: ReturnType<typeof computeUsagePace>, detail: ReturnType<typeof formatPaceDetail> | null, limit: Limit): string | null {
  if (!pace || !detail) return limit.detail ?? null
  if (!pace.willLastToReset) return detail.outlookLabel ?? detail.deltaLabel
  if (limit.compactForecast) return `Lasts · ${limit.compactForecast}`
  const rounded = Math.round(Math.abs(pace.deltaPercent))
  return detail.tone === 'on_track' || rounded === 0 ? 'On pace' : `Lasts · +${rounded}%`
}

function DepletionTrack({
  label,
  remaining,
  remainingPct,
  fillClass,
  ticks,
  paceMarker,
}: {
  label: string
  remaining: number
  remainingPct: number
  fillClass: string
  ticks?: number[]
  paceMarker: { leftPct: number; colorClass: string } | null
}) {
  return (
    <div role="meter" aria-label={`${label} remaining`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={remainingPct} className="relative h-1.5 w-full rounded-full bg-foreground/[0.08]">
      <div className="h-full w-full overflow-hidden rounded-full">
        <div className={cn('h-full rounded-full transition-[width] duration-200', fillClass)} style={{ width: `${remaining * 100}%` }} />
      </div>
      {ticks?.map((pos) => (
        <span key={pos} aria-hidden className="pointer-events-none absolute top-0 bottom-0 w-px -translate-x-1/2 bg-popover" style={{ left: `${pos * 100}%` }} />
      ))}
      {paceMarker && (
        <span aria-hidden className="pointer-events-none absolute -top-0.5 -bottom-0.5 flex w-[5px] -translate-x-1/2 items-center justify-center bg-popover" style={{ left: `${paceMarker.leftPct}%` }}>
          <span className={cn('h-full w-[2px] rounded-full', paceMarker.colorClass)} />
        </span>
      )}
    </div>
  )
}

function paceMarkerFor(pace: ReturnType<typeof computeUsagePace>, paceDetail: ReturnType<typeof formatPaceDetail> | null) {
  if (!pace || !paceDetail || pace.expectedUsed < 0.03 || pace.expectedRemaining <= 0.02 || pace.expectedRemaining >= 0.98) return null
  return { leftPct: pace.expectedRemaining * 100, colorClass: paceMarkerColor(paceDetail.tone) }
}

/**
 * CodexBar-style depletion bar in Dorks' quiet design language:
 * - Top line: label left, `% left` right
 * - Track: sleek 6px bar with subtle period dividers and a vertical pace marker
 * - Bottom line (strictly one line): survival outlook left, reset countdown right; full stats on hover
 */
export function DepletionBar({ limit, now = Date.now() }: { limit: Limit; now?: number }) {
  const used = clamp(limit.used)
  const remaining = clamp(1 - used)
  const remainingPct = Math.round(remaining * 100)
  const pace = limit.resetsAt ? computeUsagePace({ used, resetsAt: limit.resetsAt, windowMinutes: limit.windowMinutes }, now, limit.windowMinutes ?? WEEKLY_WINDOW_MINUTES) : null
  const paceDetail = pace ? formatPaceDetail(pace, { resetNoun: limit.resetNoun }) : null
  const resetText = resetLabelFor(limit, now)
  const statusText = compactPaceLabel(pace, paceDetail, limit)
  const barTooltip = [limit.title ?? `${remainingPct}% left (${Math.round(used * 100)}% used)`, paceDetail?.text, limit.forecast].filter(Boolean).join(' · ')
  const statusTone = paceDetail?.tone === 'deficit' ? 'text-[var(--toast-error)]' : paceDetail?.tone === 'warning' ? 'text-[var(--toast-warning)]' : undefined

  return (
    <div className="flex flex-col gap-1.5" title={barTooltip}>
      <div className="flex items-baseline justify-between gap-2">
        <span className="truncate font-medium text-foreground">{limit.label}</span>
        <span className="shrink-0 text-sm text-foreground tabular-nums">{remainingPct}% left</span>
      </div>
      <DepletionTrack
        label={limit.label}
        remaining={remaining}
        remainingPct={remainingPct}
        fillClass={fillColor(used, paceDetail?.tone ?? null, limit.warn)}
        ticks={limit.ticks}
        paceMarker={paceMarkerFor(pace, paceDetail)}
      />
      {(statusText || resetText) && (
        <div className="flex items-baseline justify-between gap-2 text-xs text-muted-foreground tabular-nums">
          <span className={cn('truncate', statusTone)}>{statusText}</span>
          {resetText && (
            <span title={resetTitleFor(limit)} className="shrink-0">
              {resetText}
            </span>
          )}
        </div>
      )}
    </div>
  )
}

/** A titled group with a link to the provider's usage page on the web; a full-width hairline above every group but the first. */
export function Section({
  title,
  icon: Icon,
  href,
  divided,
  children,
}: {
  title: string
  icon?: React.ComponentType<{ className?: string }>
  href?: string
  divided?: boolean
  children: React.ReactNode
}) {
  return (
    <section aria-label={title} className={cn('flex flex-col gap-3 px-3.5 pt-3 pb-3.5', divided && 'border-t border-border')}>
      <div className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-muted-foreground">
          {Icon && <Icon className="size-3.5 shrink-0" />}
          <span className="truncate">{title}</span>
        </span>
        {href && (
          <a
            href={href}
            target="_blank"
            rel="noreferrer"
            aria-label={`Open ${title} usage`}
            title={`${title} usage`}
            className="-my-1 -mr-1 flex size-6 shrink-0 items-center justify-center rounded-[6px] text-muted-foreground outline-none hover:bg-foreground/[0.04] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ArrowUpRightIcon className="size-3.5" />
          </a>
        )}
      </div>
      {children}
    </section>
  )
}

/** Backwards-compatible alias for DepletionBar. */
export function Bar({ limit }: { limit: Limit }) {
  return <DepletionBar limit={limit} />
}

export function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 text-xs">
      <span className="truncate text-muted-foreground">{label}</span>
      <span className="shrink-0 text-foreground tabular-nums">{value}</span>
    </div>
  )
}

import { useEffect, useState, type ReactNode } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { CheckIcon } from 'lucide-react'
import { cn } from 'cn'
import { ApiError, type CloudEntitlements, type CloudOrg } from '@dorks/client'
import { useStoreValue } from '@dorks/client/react'
import { PLAN_FEATURES, PLAN_NAMES, PLAN_PRICES, PLANS, TEAMS_TRIAL_DAYS, type PlanId } from '@dorks/shared'
import { Button } from '@dorks/ui/button'
import { openExternal } from '../../lib/desktop'
import { usePending } from '../../lib/pending'
import { orgName, useCloudPlace, type CloudPlace } from '../CloudPlace'
import { EmptyState } from '../EmptyState'
import { SettingsButtonRow, SettingsGroup, SettingsPageSkeleton, SettingsRow, SettingsSection, SettingsSections, SettingsSkeletonGroup, SettingsStatus, SettingsValueRow } from './kit'

// Settings › Billing: the plan of the organization you work in now, side by side with the other one, and for a paid one what the
// subscription is (renewal, trial, members). The owner subscribes (Stripe Checkout, monthly or yearly) and manages billing (Stripe's
// customer portal: payment method, invoices, switching period, cancelling); everyone else sees the plan. Through Dorks Cloud's relay.

const PERIODS = [
  { value: 'month', label: 'Monthly' },
  { value: 'year', label: 'Yearly' },
] as const
type Period = (typeof PERIODS)[number]['value']

const dollars = (cents: number) => `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}`
const day = (ms: number) => new Date(ms).toLocaleDateString(undefined, { dateStyle: 'medium' })

/** Dorks Cloud's billing answers carry its own codes: say the common ones plainly. */
function billingError(e: unknown): never {
  const status = e instanceof ApiError ? e.status : 0
  if (status === 403) throw new Error("Only the organization's owner can change its billing.")
  if (status === 503) throw new Error('Billing is not available right now. Try again later.')
  throw e
}

export function BillingPage() {
  const place = useCloudPlace()
  const navigate = useNavigate()
  if (place?.cloud && !place.cloud.user)
    return (
      <EmptyState figure="cabinet" title="Not signed in to Dorks Cloud" description="Plans belong to an organization in Dorks Cloud.">
        <Button size="sm" variant="outline" onClick={() => void navigate({ to: '/settings/$page', params: { page: 'account' } })}>
          Sign in
        </Button>
      </EmptyState>
    )
  const org = place?.org ?? place?.personal
  if (!place || !org) return <SettingsPageSkeleton />
  return <Billing key={org.id} place={place} org={org} />
}

function Billing({ place, org }: { place: CloudPlace; org: CloudOrg }) {
  const ent = useStoreValue(place.home.cloudEntitlements(org.id))
  const owner = /\bowner\b/.test(org.role ?? '') || !!org.personal
  const current: PlanId = ent.data?.plan ?? (org.plan === 'teams' ? 'teams' : 'local')
  const [period, setPeriod] = useState<Period>('month')
  const checkout = usePending()
  // Back from Stripe's pages in the browser: read the plan again.
  useEffect(() => {
    const again = () => (place.home.refreshCloudEntitlements(), place.home.refreshCloudPlaces())
    window.addEventListener('focus', again)
    return () => window.removeEventListener('focus', again)
  }, [place.home])
  const subscribe = () =>
    void checkout.run(async () => {
      const { url } = await place.home.api.cloudCheckout(org.id, { annual: period === 'year' }).catch(billingError)
      openExternal(url)
    })
  return (
    <SettingsSections>
      <SettingsSection title="Plan">
        <div className="grid gap-2.5 sm:grid-cols-2">
          {PLANS.map((id) => {
            const offered = id === 'teams' && current !== 'teams'
            return (
              <PlanCard
                key={id}
                id={id}
                current={id === current}
                period={offered ? period : 'month'}
                // The period belongs to the plan it prices: a segmented choice at the top of the card on offer, the state on the others.
                top={offered ? <PeriodSwitch value={period} onChange={setPeriod} /> : <PlanState>{id === current ? 'Current plan' : 'Included'}</PlanState>}
              >
                {offered &&
                  (owner ? (
                    <Button className="w-full" disabled={checkout.pending} onClick={subscribe}>
                      {checkout.pending ? 'Opening Checkout…' : `Upgrade to ${PLAN_NAMES.teams}`}
                    </Button>
                  ) : (
                    <p className="text-xs text-muted-foreground">The owner of {orgName(org, place.cloud)} can upgrade</p>
                  ))}
              </PlanCard>
            )
          })}
        </div>
        <SettingsStatus error={checkout.error} />
      </SettingsSection>
      {current === 'teams' && <Subscription place={place} org={org} owner={owner} ent={ent.data} failed={!!ent.error && !ent.data} />}
    </SettingsSections>
  )
}

/** Monthly or yearly, a two-segment control filling the card's top: 6px inside the card's 8px, 4px segments inside that. */
function PeriodSwitch({ value, onChange }: { value: Period; onChange: (p: Period) => void }) {
  return (
    <div role="radiogroup" aria-label="Billing period" className="grid h-8 grid-cols-2 gap-0.5 rounded-[6px] bg-foreground/[0.05] p-0.5">
      {PERIODS.map((p) => (
        <button
          key={p.value}
          type="button"
          role="radio"
          aria-checked={value === p.value}
          onClick={() => onChange(p.value)}
          className={cn(
            'rounded-[4px] text-sm text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/30',
            value === p.value && 'bg-surface text-foreground dark:bg-foreground/10',
          )}
        >
          {p.label}
        </button>
      ))}
    </div>
  )
}

/** Where a segmented choice would be on a card that has none: the plan's state, in the same 32px strip. */
function PlanState({ children }: { children: ReactNode }) {
  return <div className="flex h-8 items-center justify-center rounded-[6px] bg-foreground/[0.03] text-sm text-muted-foreground">{children}</div>
}

/**
 * One plan, as a card after the classic pricing card in our proportions: the strip on top (the period switch, or the plan's state), its
 * name, the price large with `/mo` and how it is billed, what it includes, and its action at the foot. 8px card, 6px controls, no shadow.
 */
function PlanCard({ id, current, period, top, children }: { id: PlanId; current: boolean; period: Period; top: ReactNode; children?: ReactNode }) {
  const price = PLAN_PRICES[id]
  const free = price.monthlyCents === 0
  const perMonth = period === 'year' ? price.yearlyCents / 12 : price.monthlyCents
  const billed = free
    ? 'Free, on your own Mac'
    : period === 'year'
      ? `${dollars(price.yearlyCents)} billed yearly, 2 months free`
      : current
        ? 'Billed monthly'
        : `Billed monthly, cancel anytime${id === 'teams' ? ` · ${TEAMS_TRIAL_DAYS}-day free trial` : ''}`
  return (
    <div
      data-testid={`plan-${id}`}
      aria-current={current || undefined}
      className={cn('flex min-w-0 flex-col gap-4 rounded-[8px] border border-border bg-surface p-2 pb-3 dark:border-transparent', current && 'border-foreground/20 dark:border-foreground/20')}
    >
      {top}
      <div className="flex flex-col gap-2 px-2">
        <span className="text-sm">{PLAN_NAMES[id].replace(/^Dorks /, '')}</span>
        <span className="flex items-baseline gap-0.5 tabular-nums">
          <span className="self-start pt-1 text-sm">$</span>
          <span className="text-[32px] leading-none tracking-tight">{(perMonth / 100).toFixed(perMonth % 100 ? 2 : 0)}</span>
          <span className="text-sm text-muted-foreground">/mo</span>
        </span>
        <span className="text-xs text-muted-foreground">{billed}</span>
      </div>
      <ul className="flex flex-1 flex-col gap-2.5 px-2 text-sm">
        {PLAN_FEATURES[id].map((f) => (
          <li key={f} className="flex items-center gap-2.5">
            <span aria-hidden className="grid size-4 shrink-0 place-items-center rounded-full bg-foreground/[0.06]">
              <CheckIcon className="size-2.5" strokeWidth={3} />
            </span>
            {f}
          </li>
        ))}
      </ul>
      {children && <div className="px-1">{children}</div>}
    </div>
  )
}

/** A paid org's subscription: trial or renewal date and members, with Manage billing (Stripe's portal) for its owner. */
function Subscription({ place, org, owner, ent, failed }: { place: CloudPlace; org: CloudOrg; owner: boolean; ent: CloudEntitlements | undefined; failed: boolean }) {
  const { run, pending, error } = usePending()
  const manage = () =>
    void run(async () => {
      const { url } = await place.home.api.cloudBillingPortal(org.id).catch(billingError)
      openExternal(url)
    })
  return (
    <SettingsSection title="Subscription">
      {!ent && !failed ? (
        <SettingsSkeletonGroup rows={2} />
      ) : (
        <SettingsGroup label="subscription">
          {failed && <SettingsRow label="Could not load the subscription" description="Check the connection, then open this page again." />}
          {ent?.trial && <SettingsValueRow label="Free trial" value={ent.trial.endsAt ? `Ends ${day(ent.trial.endsAt)}` : 'On'} />}
          {ent && <SettingsValueRow label={ent.trial ? 'First charge' : 'Renews'} value={ent.periodEnd ? day(ent.periodEnd) : 'Not scheduled'} tone={ent.periodEnd ? 'default' : 'muted'} />}
          {ent && <SettingsValueRow label="Members" value={`${ent.members} of ${ent.memberLimit}`} />}
          {owner && <SettingsButtonRow label="Payment method and invoices" description="In Stripe" actionLabel={pending ? 'Opening…' : 'Manage billing'} disabled={pending} onAction={manage} />}
        </SettingsGroup>
      )}
      <SettingsStatus error={error} />
    </SettingsSection>
  )
}

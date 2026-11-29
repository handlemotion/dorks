import { useEffect, useState, type ReactNode } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { CheckIcon } from 'lucide-react'
import { cn } from 'cn'
import { ApiError, type CloudEntitlements, type CloudOrg } from '@dorks/client'
import { useStoreValue } from '@dorks/client/react'
import { PLAN_FEATURES, PLAN_NAMES, PLAN_PRICES, PLANS, TEAMS_TRIAL_DAYS, type PlanId } from '@dorks/shared'
import { Button } from '@dorks/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@dorks/ui/select'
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
          {PLANS.map((id) => (
            <PlanCard key={id} id={id} current={id === current} period={current === 'teams' ? 'month' : period}>
              {id === current ? (
                <span className="text-xs text-muted-foreground">Current plan</span>
              ) : id === 'teams' && owner ? (
                // How it is billed sits with the button it changes, at the card's foot.
                <div className="flex w-full items-center gap-2">
                  <PeriodSelect value={period} onChange={setPeriod} />
                  <Button size="sm" className="min-w-0 flex-1" disabled={checkout.pending} onClick={subscribe}>
                    {checkout.pending ? 'Opening Checkout…' : `Upgrade to ${PLAN_NAMES.teams}`}
                  </Button>
                </div>
              ) : id === 'teams' ? (
                <span className="text-xs text-muted-foreground">The owner of {orgName(org, place.cloud)} can upgrade</span>
              ) : null}
            </PlanCard>
          ))}
        </div>
        <SettingsStatus error={checkout.error} />
      </SettingsSection>
      {current === 'teams' && <Subscription place={place} org={org} owner={owner} ent={ent.data} failed={!!ent.error && !ent.data} />}
    </SettingsSections>
  )
}

function PeriodSelect({ value, onChange }: { value: Period; onChange: (p: Period) => void }) {
  return (
    <Select items={PERIODS} value={value} onValueChange={(v) => v && onChange(v as Period)}>
      <SelectTrigger size="sm" aria-label="Billing period" className="w-auto min-w-28">
        <SelectValue />
      </SelectTrigger>
      <SelectContent align="end">
        {PERIODS.map((p) => (
          <SelectItem key={p.value} value={p.value}>
            {p.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

/** One plan, as a card: its name and price, what it includes, and its action (or Current plan) at the foot. */
function PlanCard({ id, current, period, children }: { id: PlanId; current: boolean; period: Period; children: ReactNode }) {
  const price = PLAN_PRICES[id]
  const free = price.monthlyCents === 0
  return (
    <div
      data-testid={`plan-${id}`}
      aria-current={current || undefined}
      className={cn('flex min-w-0 flex-col gap-4 rounded-[6px] border border-border bg-surface p-4 dark:border-transparent', current && 'border-foreground/25 dark:border-foreground/25')}
    >
      <div className="flex flex-col gap-1">
        <span className="text-sm">{PLAN_NAMES[id]}</span>
        <span className="text-sm text-muted-foreground tabular-nums">
          {free ? (
            'Free'
          ) : (
            <>
              <span className="text-foreground">{dollars(period === 'year' ? price.yearlyCents : price.monthlyCents)}</span> per {period}
              {period === 'year' ? ', 2 months free' : ''}
            </>
          )}
        </span>
        {id === 'teams' && !current && <span className="text-xs text-muted-foreground">{TEAMS_TRIAL_DAYS}-day free trial on the first subscription</span>}
      </div>
      <ul className="flex flex-1 flex-col gap-2 text-xs text-muted-foreground">
        {PLAN_FEATURES[id].map((f) => (
          <li key={f} className="flex gap-2">
            <CheckIcon aria-hidden className="mt-px size-3.5 shrink-0 text-foreground" />
            {f}
          </li>
        ))}
      </ul>
      <div className="flex min-h-8 items-center">{children}</div>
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

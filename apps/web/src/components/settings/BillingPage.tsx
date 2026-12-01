import { useEffect, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { ApiError, type CloudEntitlements, type CloudOrg } from '@dorks/client'
import { useStoreValue } from '@dorks/client/react'
import { PLAN_FEATURES, PLAN_NAMES, PLAN_PRICES, PLANS, TEAMS_TRIAL_DAYS, type PlanId } from '@dorks/shared'
import { Button } from '@dorks/ui/button'
import { openExternal } from '../../lib/desktop'
import { usePending } from '../../lib/pending'
import { orgName, useCloudPlace, type CloudPlace } from '../CloudPlace'
import { SettingsEmptyState } from './kit/empty'
import { SettingsCardState, SettingsPlanCard, SettingsPlanGrid, SettingsSegmented } from './kit/plan'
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

/** How a plan is billed, under its price. */
function billedLine(id: PlanId, period: Period, current: boolean) {
  const price = PLAN_PRICES[id]
  if (price.monthlyCents === 0) return 'Free for one person'
  if (period === 'year') return `${dollars(price.yearlyCents)} billed yearly, 2 months free`
  if (current) return 'Billed monthly'
  return `Billed monthly, cancel anytime${id === 'teams' ? ` · ${TEAMS_TRIAL_DAYS}-day free trial` : ''}`
}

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
      <SettingsEmptyState figure="vault" title="Not signed in to Dorks Cloud" description="Plans belong to an organization in Dorks Cloud.">
        <Button size="sm" variant="outline" onClick={() => void navigate({ to: '/settings/$page', params: { page: 'account' } })}>
          Sign in
        </Button>
      </SettingsEmptyState>
    )
  const org = place?.org ?? place?.personal
  if (!place || !org) return <SettingsPageSkeleton />
  return <Billing key={org.id} place={place} org={org} />
}

function Billing({ place, org }: { place: CloudPlace; org: CloudOrg }) {
  const ent = useStoreValue(place.home.cloudEntitlements(org.id))
  const owner = /\bowner\b/.test(org.role ?? '') || !!org.personal
  const current: PlanId = ent.data?.plan ?? (org.plan === 'teams' ? 'teams' : 'local')
  const [chosen, setPeriod] = useState<Period>('month')
  const checkout = usePending()
  // Back from Stripe's pages in the browser: read the plan again.
  useEffect(() => {
    const again = () => (place.home.refreshCloudEntitlements(), place.home.refreshCloudPlaces())
    window.addEventListener('focus', again)
    return () => window.removeEventListener('focus', again)
  }, [place.home])
  const subscribe = () =>
    void checkout.run(async () => {
      const { url } = await place.home.api.cloudCheckout(org.id, { annual: chosen === 'year' }).catch(billingError)
      openExternal(url)
    })
  return (
    <SettingsSections>
      <SettingsSection title="Plan">
        <SettingsPlanGrid>
          {PLANS.map((id) => {
            const offered = id === 'teams' && current !== 'teams'
            const period: Period = offered ? chosen : 'month'
            const price = PLAN_PRICES[id]
            return (
              <SettingsPlanCard
                key={id}
                testId={`plan-${id}`}
                name={PLAN_NAMES[id].replace(/^Dorks /, '')}
                cents={period === 'year' ? price.yearlyCents / 12 : price.monthlyCents}
                billed={billedLine(id, period, id === current)}
                features={PLAN_FEATURES[id]}
                current={id === current}
                // The period belongs to the plan it prices: a segmented choice at the top of the card on offer, the state on the others.
                top={
                  offered ? (
                    <SettingsSegmented label="Billing period" value={chosen} options={PERIODS} onChange={setPeriod} />
                  ) : (
                    <SettingsCardState>{id === current ? 'Current plan' : 'Included'}</SettingsCardState>
                  )
                }
              >
                {offered &&
                  (owner ? (
                    <Button className="w-full" disabled={checkout.pending} onClick={subscribe}>
                      {checkout.pending ? 'Opening Checkout…' : `Upgrade to ${PLAN_NAMES.teams}`}
                    </Button>
                  ) : (
                    <p className="text-xs text-muted-foreground">The owner of {orgName(org, place.cloud)} can upgrade</p>
                  ))}
              </SettingsPlanCard>
            )
          })}
        </SettingsPlanGrid>
        <SettingsStatus error={checkout.error} />
      </SettingsSection>
      {current === 'teams' && <Subscription place={place} org={org} owner={owner} ent={ent.data} failed={!!ent.error && !ent.data} />}
    </SettingsSections>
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

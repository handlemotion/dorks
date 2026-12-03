import { CircleCheck } from "lucide-react";
import { useState } from "react";
import { PLAN_PRICES, TEAMS_TRIAL_DAYS } from "@dorks/shared";
import { Button } from "#/components/ui/button";
import { cn } from "@dorks/ui/cn";
import { DOWNLOAD_URL } from "./Download";

/**
 * The landing page's plans, after the features (the header's Pricing link lands here). Prices and the trial come from
 * @dorks/shared's plans, which match dorks-cloud's PLAN_CONFIG; what each plan includes is what the Worker grants it (Teams:
 * presence, hosted automations, production-like testing, up to 50 members).
 */

type Period = "month" | "year";

const dollars = (cents: number) => `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}`;

/** New teams start in the site's onboarding, which offers the trial through Stripe Checkout. */
const TEAMS_URL = "/login?next=/onboarding";

const FREE_PERKS = ["Sessions on your Mac or in the cloud", "Cloud sandboxes on your own Boat account", "Your own AI and GitHub accounts", "One member"];

const TEAMS_PERKS = ["Everything in Free", "Up to 50 members, one price", "Shared chats with live presence", "Hosted automations that run around the clock", "Changes checked on production-like data"];

export function Pricing() {
  const [period, setPeriod] = useState<Period>("month");
  const teams = PLAN_PRICES.teams;
  return (
    <section id="pricing" aria-labelledby="pricing-heading" className="w-full scroll-mt-16">
      <div className="flex flex-col items-center gap-4 px-6 pt-[120px] pb-[60px] text-center">
        <h2 id="pricing-heading" className="font-serif text-[32px] leading-[1.3] text-black sm:text-[40px]">
          Pricing
        </h2>
        <p className="max-w-[480px] text-[17px] leading-[22px] text-neutral-500">Free for one person. Teams pay one flat price, not per seat.</p>
        <div role="radiogroup" aria-label="Billing period" className="mt-4 inline-flex rounded-full bg-[#f2f2f2] p-[3px]">
          {(["month", "year"] as const).map((p) => (
            <button
              key={p}
              type="button"
              role="radio"
              aria-checked={period === p}
              onClick={() => setPeriod(p)}
              className={cn(
                "h-8 cursor-pointer rounded-full px-3.5 text-sm transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-[#3b6be8]/60",
                period === p ? "bg-white text-black" : "text-neutral-500 hover:text-black",
              )}
            >
              {p === "month" ? "Monthly" : "Yearly"}
            </button>
          ))}
        </div>
      </div>

      <div className="w-full border-y border-[#eaeaea] px-5 sm:px-12 xl:px-[clamp(64px,6.6vw,140px)]">
        <div className="mx-auto grid w-full max-w-[1310px] border-x border-[#eaeaea] md:grid-cols-2">
          <Plan
            name="Free"
            price="$0"
            per={period}
            note="For one person"
            body="For working on your own, with agents on your Mac or in the cloud."
            perks={FREE_PERKS}
            action={
              <Button variant="outline" size="lg" nativeButton={false} render={<a href={DOWNLOAD_URL} />}>
                Download for Mac
              </Button>
            }
          />
          <Plan
            name="Teams"
            price={dollars(period === "year" ? teams.yearlyCents : teams.monthlyCents)}
            per={period}
            note={period === "year" ? "Per organization, two months free" : "Per organization, cancel any time"}
            body="For teams that work with agents together and want every change tested before it ships."
            perks={TEAMS_PERKS}
            action={
              <Button variant="ink" size="lg" nativeButton={false} render={<a href={TEAMS_URL} />}>
                Start {TEAMS_TRIAL_DAYS}-day free trial
              </Button>
            }
            className="max-md:border-t md:border-l"
          />
        </div>
      </div>
    </section>
  );
}

function Plan({
  name,
  price,
  per,
  note,
  body,
  perks,
  action,
  className,
}: {
  name: string;
  price: string;
  per: string;
  note: string;
  body: string;
  perks: string[];
  action: React.ReactNode;
  className?: string;
}) {
  return (
    <article className={cn("flex flex-col gap-10 border-[#eaeaea] px-6 py-10 sm:px-10", className)}>
      <div className="flex flex-col gap-4">
        <h3 className="text-[17px] leading-[22px] text-black">{name}</h3>
        <p className="flex items-baseline gap-1.5">
          <span className="font-serif text-[40px] leading-none text-black tabular-nums">{price}</span>
          <span className="text-sm text-neutral-500">/{per}</span>
        </p>
        <p className="text-sm text-[#afafaf]">{note}</p>
        <p className="max-w-[420px] text-[17px] leading-[22px] text-neutral-500">{body}</p>
      </div>
      <ul className="flex flex-1 flex-col gap-3">
        {perks.map((perk) => (
          <li key={perk} className="flex items-start gap-2.5 text-[15px] leading-5 text-black">
            <CircleCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0 stroke-[1.75] text-neutral-400" />
            {perk}
          </li>
        ))}
      </ul>
      {action}
    </article>
  );
}

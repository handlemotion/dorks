import { Progress } from '@dorks/ui/progress'
import { SettingsRow } from '../kit'

/** How much of a limit is used: the label, the count over a thin bar (brand, red once used up). After Transitive's meter row. */
export function SettingsMeterRow({ label, value, share }: { label: string; value: string; share: number }) {
  const used = Math.min(1, Math.max(0, share))
  return (
    <SettingsRow
      label={label}
      className="pe-4"
      control={
        <div className="flex w-full flex-col gap-1.5 @md:w-48 @md:items-end">
          <span className="text-sm tabular-nums">{value}</span>
          <Progress
            value={Math.round(used * 100)}
            aria-label={`${label} used`}
            className={`w-full [&_[data-slot=progress-track]]:h-1 ${used >= 1 ? '[&_[data-slot=progress-indicator]]:bg-destructive' : '[&_[data-slot=progress-indicator]]:bg-brand'}`}
          />
        </div>
      }
    />
  )
}

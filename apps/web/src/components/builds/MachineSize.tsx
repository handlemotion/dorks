import type { BuildView } from '@dorks/client'
import { useDorksClient } from '@dorks/client/react'
import { oneSizeUp } from '@dorks/shared'
import { Switch } from '@dorks/ui/switch'
import { SettingsGroup, SettingsRow, SettingsSelectRow } from '../settings/kit'
import { usePending } from '../../lib/pending'
import { growSizes, largestSize, SIZES, sizeOf } from './format'

/** Grow on Demand: the switch, and the largest size a worker may grow to (only when there is a bigger size). */
function GrowOnDemand({ build }: { build: BuildView }) {
  const { actions } = useDorksClient()
  const { run } = usePending()
  const options = growSizes(build.machineType)
  const canGrow = options.length > 0
  const on = build.growOnDemand === true && canGrow
  return (
    <>
      <SettingsRow
        label="Grow on Demand"
        htmlFor="build-grow-on-demand"
        description={canGrow ? 'Moves a worker to a bigger machine when it runs short of memory, and back when it sleeps.' : 'This build is already on the largest size.'}
        control={<Switch id="build-grow-on-demand" checked={on} disabled={!canGrow} onCheckedChange={(next) => void run(() => actions.updateBuild(build.id, { growOnDemand: next }))} />}
      />
      {on && (
        <SettingsSelectRow
          label="Largest Size"
          description="Sizes your Boat plan does not include are skipped."
          value={largestSize(build)}
          options={options}
          // The default choice is stored as null, so it keeps following the build's size.
          onValueChange={(v) => void run(() => actions.updateBuild(build.id, { maxMachineType: v === oneSizeUp(build.machineType) ? null : v }))}
        />
      )}
    </>
  )
}

export function MachineSize({ build }: { build: BuildView }) {
  const { actions } = useDorksClient()
  const { run } = usePending()
  return (
    <>
      <SettingsGroup label="machine">
        <SettingsSelectRow
          label="Size"
          description={`${sizeOf(build.machineType).price} while a worker runs`}
          value={build.machineType}
          options={SIZES}
          onValueChange={(v) => void run(() => actions.updateBuild(build.id, { machineType: v }))}
        />
        {build.growOnDemand !== undefined && <GrowOnDemand build={build} />}
      </SettingsGroup>
    </>
  )
}

import { MACHINE_MEMORY_GB, type MachineType } from '@dorks/shared'

/** The size a worker's box is on now, and the size its build starts it on when that is known (the tooltip says "grown from"). */
export interface MachineNow {
  size: MachineType
  base?: MachineType
}

/** The footer's words for the box: the build's name with the memory it runs on, and a tooltip saying so (and where it grew from). */
export function machineBar(name: string, machine?: MachineNow | null) {
  if (!machine) return { text: name, title: undefined }
  const gb = `${MACHINE_MEMORY_GB[machine.size]} GB`
  const grown = machine.base && MACHINE_MEMORY_GB[machine.base] < MACHINE_MEMORY_GB[machine.size]
  return { text: `${name} · ${gb}`, title: grown ? `Running on ${gb} (grown from ${MACHINE_MEMORY_GB[machine.base!]} GB)` : `Running on ${gb}` }
}

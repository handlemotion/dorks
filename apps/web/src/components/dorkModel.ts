import type { AgentModelChoice } from '@dorks/shared'
import { claudeModelChoices } from '@dorks/shared'
import { toast } from 'sonner'
import { errorMessage, useDorksClient, useSettings } from '@dorks/client/react'
import { pickedModelName, type AgentProvider, type ModelPicker } from './ChatComposer'
import type { DorkView } from './SessionChat'

/**
 * What lets a running session's model picker move it to another runtime (the Worker's agentSwitch.ts): any connected provider's model can
 * be picked, as in a new session. The same runtime's model applies from its next turn; another runtime's restarts it there from its next
 * message, in a fresh session briefed with a handoff. Undefined where it cannot move: a Pi dork (its brain runs in the Worker), an archived one.
 */
export function useModelSwitch(dork: DorkView) {
  const { actions } = useDorksClient()
  const settings = useSettings()
  if (dork.provider === 'pi' || dork.archived) return undefined
  const local = dork.location === 'local'
  const catalog: Partial<Record<AgentProvider, AgentModelChoice[]>> = {
    claude: claudeModelChoices(settings?.claudeModels),
    antigravity: settings?.antigravityModels,
    codex: settings?.codexModels,
  }
  return {
    setProvider: (provider: AgentProvider, choice?: { model?: string; effort?: string }) =>
      void actions
        .chooseModel(dork.id, choice?.model ?? null, choice?.effort ?? null, false, provider)
        .catch((e: unknown) => toast.error('Could not change the model', { description: errorMessage(e) })),
    // A local session's CLIs use their own logins on the Mac; a cloud one, the sign-ins in Settings › Connections.
    codexEnabled: local || !!settings?.codexAccount,
    codexHidden: !local && settings?.codexHosted === false,
    antigravityEnabled: local || !!settings?.antigravityReady,
    devinEnabled: local || !!settings?.devinReady,
    // OpenCode runs only on a Mac.
    openCodeEnabled: local,
    catalog,
  }
}

/** While a move to another runtime waits for the next message: the one quiet line the picker shows ("Switches to Gemini Neon on the next message"). */
export function switchNote(dork: DorkView, picker: ModelPicker | undefined, catalog?: Partial<Record<AgentProvider, AgentModelChoice[]>>) {
  if (!dork.switchPending) return undefined
  return `Switches to ${pickedModelName(dork.provider ?? 'claude', picker, catalog, dork.codexModel?.model)} on the next message`
}

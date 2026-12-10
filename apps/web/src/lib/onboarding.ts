import type { Settings } from '@dorks/client'

export type StepId = 'boat' | 'snapshot' | 'agents' | 'github'

export const STEPS: { id: StepId; title: string }[] = [
  { id: 'boat', title: 'Boat account' },
  { id: 'snapshot', title: 'Base snapshot' },
  { id: 'agents', title: 'Agent sign-in' },
  { id: 'github', title: 'GitHub' },
]

export const stepDone = (s: Settings): Record<StepId, boolean> => ({
  boat: s.boatKey,
  snapshot: !!s.baseSnapshotId,
  // One agent is enough to start. Claude (a token) is the default; Codex's ChatGPT sign-in or Antigravity's Google sign-in alone
  // also count.
  agents: s.claudeToken || !!s.codexAccount || !!s.antigravityReady || !!s.devinReady,
  github: s.github.configured,
})

/**
 * What starting a dork needs (docs/onboarding.md): nothing up front on a Pi brain, which asks its member for their own model by card
 * in its thread (dorks-cloud src/runtime/modelCredentials.ts); an agent sign-in and a box for a Claude Code brain. GitHub is not asked
 * for up front: a dork works in no repository, and it asks for GitHub (and Boat, on a Pi brain) by card when a worker first needs it.
 */
export const canStartDork = (s: Settings, brain: 'claude' | 'pi') => brain === 'pi' || (stepDone(s).agents && s.boatKey && !!s.baseSnapshotId)

/** The setup steps starting a dork still waits on, in the checklist's order. */
export const dorkSetupSteps = (s: Settings, brain: 'claude' | 'pi'): StepId[] => {
  const d = stepDone(s)
  const needs: StepId[] = brain === 'pi' ? [] : (['boat', 'agents', 'snapshot'] as const).filter((id) => !d[id])
  return needs
}

/** What creating a session needs. Agent sign-in is checked per provider when one is chosen. */
export const canCreate = (s: Settings) => s.boatKey && !!s.baseSnapshotId && s.github.configured

/** What a local session needs (docs/local-dorks.md): this client may start one, and GitHub; no Boat and no snapshot. */
export const canCreateLocal = (s: Settings) => !!s.local?.available && s.github.configured

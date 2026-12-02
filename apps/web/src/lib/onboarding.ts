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

/** What creating a session needs. Agent sign-in is checked per provider when one is chosen. */
export const canCreate = (s: Settings) => s.boatKey && !!s.baseSnapshotId && s.github.configured

/** What a local session needs (docs/local-dorks.md): this client may start one, and GitHub; no Boat and no snapshot. */
export const canCreateLocal = (s: Settings) => !!s.local?.available && s.github.configured

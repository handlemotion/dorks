import type { DorkMode } from '@dorks/shared'

// A session's mode (docs/modes.md) is set by where it starts, not by a menu: a dork from New dork, else a worker. These are the
// composer's hints.

/** The session's mode, for the composer: what it asks for and whether it needs a repository. */
export interface ModeChoice {
  value: DorkMode
}

/** The box's hint for each mode when the caller gives none. */
export const MODE_HINTS: Record<DorkMode, string> = {
  code: 'Ask the agent to change your code...',
  nerd: 'Ask your dork anything...',
}

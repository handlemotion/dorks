import type { DorkMode } from '@dorks/shared'

/**
 * What a thread is shown as, the one rule every dork-or-worker choice in the app goes through (docs/modes.md, "Dorks"):
 *
 * - a **dork** is a named, persistent agent you text: a top-level nerd (`mode: 'nerd'`, no `parentId`);
 * - a **worker** is a coding session: one a dork started (it has a `parentId`) or one the owner started on its own (`mode: 'code'`).
 *
 * Nothing else decides it: not the window's width, the phone, or the panel the thread is drawn in.
 */
export type ScreenKind = 'dork' | 'worker'

/** The fields that decide it, so a sidebar row, a session and a demo all answer the same way. */
export type ScreenOf = { mode?: DorkMode | null; parentId?: string | null }

export const screenKind = (view: ScreenOf): ScreenKind => (view.mode === 'nerd' && !view.parentId ? 'dork' : 'worker')

export const isDork = (view: ScreenOf) => screenKind(view) === 'dork'

/** The chrome each kind of screen has, and never the other's. */
export type ScreenChrome = {
  kind: ScreenKind
  /** `messages`: bubbles, the face in the left rail and workers' reports as folded lines; `transcript`: the coding transcript (Worked for, tool lines). */
  look: 'messages' | 'transcript'
  /** `pill`: the face and name centred (DorkHeader); `title`: the page header with the title, the crumb to its dork and the PR meta. */
  header: 'pill' | 'title'
  /** The message index ticks at the transcript's right edge. */
  toc: boolean
  /** The end of the thread: typing dots, or the status line ("Claude is working", the step and its clock). */
  end: 'typing' | 'status'
  /** The right panel: the dork's Details, Artifacts, Workers and PRs (CrewDetails), or the worker's PR, diff and checks (ChatDetails). */
  details: 'crew' | 'chat'
  /** The face on the ball, or the face alone (DorkFace `fill="none"`). */
  face: 'ball' | 'none'
  /** The composer: "Message <name>" with no repo or model controls, or the coding composer that steers while the agent works. */
  composer: 'message' | 'steer'
}

export const SCREEN_CHROME: Record<ScreenKind, ScreenChrome> = {
  dork: { kind: 'dork', look: 'messages', header: 'pill', toc: false, end: 'typing', details: 'crew', face: 'none', composer: 'message' },
  worker: { kind: 'worker', look: 'transcript', header: 'title', toc: true, end: 'status', details: 'chat', face: 'ball', composer: 'steer' },
}

export const screenChrome = (view: ScreenOf): ScreenChrome => SCREEN_CHROME[screenKind(view)]

/** The composer's hint: a dork is messaged by name, always; a worker's says Enter steers while its agent works (`steer`), else the composer's own. */
export const composerPlaceholder = (chrome: ScreenChrome, name: string, steer: string | undefined) => (chrome.composer === 'message' ? `Message ${name}` : steer)

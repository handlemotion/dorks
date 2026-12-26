/**
 * Props for a field people write sentences in (a message, a reply, a comment): the platform's spelling underline, autocorrect and a
 * capital at the start of each sentence. Fields for code, IDs, URLs and keys keep them off; `Input` in `@dorks/ui` is off by default.
 */
export const PROSE_INPUT = { spellCheck: true, autoCorrect: 'on', autoCapitalize: 'sentences' } as const

/** Whether the browser is running on macOS (excluding iPhone and iPad, including iPadOS desktop mode). */
export function isMacOS(userAgent: string, maxTouchPoints = 0): boolean {
  return /Mac/.test(userAgent) && !/iPhone|iPad|iPod/.test(userAgent) && maxTouchPoints <= 1
}

/**
 * Autocorrect setting for the composer: off in the Mac desktop app and Mac browsers so words are left alone while typing, while
 * spellcheck underlines stay on and phones keep autocorrect.
 */
export function composerAutoCorrect(opts?: { desktop?: boolean; phone?: boolean; userAgent?: string; maxTouchPoints?: number }): 'on' | 'off' {
  if (opts?.phone) return 'on'
  if (opts?.desktop) return 'off'
  const ua = opts?.userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '')
  const touch = opts?.maxTouchPoints ?? (typeof navigator !== 'undefined' ? navigator.maxTouchPoints : 0)
  return isMacOS(ua, touch) ? 'off' : 'on'
}

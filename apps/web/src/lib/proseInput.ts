/**
 * Props for a field people write sentences in (a message, a reply, a comment): the platform's spelling underline, autocorrect and a
 * capital at the start of each sentence. Fields for code, IDs, URLs and keys keep them off; `Input` in `@dorks/ui` is off by default.
 */
export const PROSE_INPUT = { spellCheck: true, autoCorrect: 'on', autoCapitalize: 'sentences' } as const

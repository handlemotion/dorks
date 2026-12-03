// The effort each model starts at, kept in one place so what the composer shows is what it sends.
//
// A model starts at the effort the owner last picked for it (remembered in this browser, with no expiry), else at the one its maker
// recommends (as of November 2026):
// - Claude Opus 5.5 and Haiku 5.5: medium, Anthropic's default for them (platform.claude.com, "Effort"); every other Claude model
//   with efforts (Fable, Sonnet, older Opus): high, Anthropic's default for the rest.
// - Codex (GPT Sol and Astra): medium, where OpenAI says to start.
// - Antigravity (Gemini): medium. Neon defaults to high upstream, but medium does most work for far fewer thinking tokens.
// A recommendation the model does not offer falls to the nearest one it does.

import { nearestEffort, recommendedEffort } from '@dorks/shared'

const KEY = 'dorks.efforts.v1'

/** What the owner picked, by `provider:model` (an Antigravity model by its family, without the effort suffix). */
function saved(): Record<string, string> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    return v && typeof v === 'object' ? (v as Record<string, string>) : {}
  } catch {
    return {}
  }
}

/** Remembers the effort the owner picked for a model, for every session after this one. */
export function rememberEffort(provider: string, model: string | undefined, effort: string) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...saved(), [`${provider}:${model ?? ''}`]: effort }))
  } catch {
    /* storage full or blocked: the recommendation still applies */
  }
}

/** The effort a model starts at: the owner's last pick for it when the model offers it, else the recommendation. None without efforts. */
export function startingEffort(provider: string, model: string | undefined, efforts: readonly string[], hint?: string): string | undefined {
  if (!efforts.length) return undefined
  const mine = saved()[`${provider}:${model ?? ''}`]
  if (mine && efforts.includes(mine)) return mine
  return nearestEffort(efforts, recommendedEffort(provider, model, hint))
}

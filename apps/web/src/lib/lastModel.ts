import type { AgentProvider } from '../components/ChatComposer'

const KEY = 'dorks.lastModel.v1'

export type ModelChoice = { model?: string; effort?: string; fast?: boolean }
type Selection = ModelChoice & { provider: AgentProvider }

export function lastModel(): Selection | undefined {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null')
    const provider = saved?.provider
    if (provider !== 'claude' && provider !== 'codex' && provider !== 'antigravity' && provider !== 'opencode' && provider !== 'devin') return undefined
    return {
      provider,
      model: typeof saved.model === 'string' ? saved.model : undefined,
      effort: typeof saved.effort === 'string' ? saved.effort : undefined,
      fast: saved.fast === true,
    }
  } catch {
    return undefined
  }
}

export function rememberModel(selection: Selection) {
  try {
    localStorage.setItem(KEY, JSON.stringify(selection))
  } catch {
    /* Storage can be blocked. The current picker still works. */
  }
}

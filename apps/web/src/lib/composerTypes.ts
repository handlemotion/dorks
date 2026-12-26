import type { AgentModelChoice } from '@dorks/shared'

/**
 * The Claude model menu's state. `choices` are the models the agent itself reported (the CLI's own list, never one kept here);
 * `model`, `effort` and `fast` are the session's choice (absent: the agent's default, fast mode off); `active` is what the agent
 * confirmed it runs.
 */
export interface ModelPicker {
  choices: AgentModelChoice[]
  model?: string
  effort?: string
  fast?: boolean
  active?: { model?: string; effort?: string }
  onChange: (model: string | undefined, effort: string | undefined, fast: boolean) => void
}

/**
 * What a sent message names: the server ids of its attached images. From a composer that `sendsWhileUploading`, an image still on its
 * way has a stand-in `id` and `ready`, which resolves its server id; `preview` is its local copy.
 */
export type AttachedImage = { id: string; name: string; preview?: string; ready?: Promise<string> }

export const withImages = (text: string, images: AttachedImage[]) => [text.trim(), ...images.map((i) => `![${i.name.replace(/[[\]\n]/g, ' ')}](dorks-image:${i.id})`)].filter(Boolean).join('\n\n')

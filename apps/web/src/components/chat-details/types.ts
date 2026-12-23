import type { Block, SubscriptionView } from '@dorks/shared'
import type { ComputerSource } from '../ComputerView'
import type { SimulatorSource } from '../IosSimulatorView'
import type { PreviewServer } from '../PreviewBrowser'
import type { ProgressTask, ProgressTurn } from '../../lib/progress'
import type { FileChange, PullRequestPanelData } from '../PullRequestPanel'
import type { PrStatusState } from '../PrStatus'
import type { OpenedFile } from '@dorks/client'
import type { WorkspaceSource } from './Files'

/** A file the agent produced in the chat: a screenshot, a design, a document. */
export type Artifact = {
  id: string
  name: string
  /** Short type label, e.g. "PNG". */ type: string
  src?: string
  /** A smaller copy of `src` for tiles and lists. */
  thumb?: string
  href?: string
  /** Opens it in place (a document a dork's brain wrote opens as a tab of its details). */
  onOpen?: () => void
  /** The image's `dorks-image` id on the session's server: it can be commented on in the lightbox. */ imageId?: string
  /** Pixel size of an image, when known. */ width?: number
  height?: number
}

/** Everything Chat details can show. Missing parts show an empty state in their tab. */
export type ChatDetailsData = {
  /** The agent's work, by turn: every tool call, edit and progress message, which the thread leaves out. */
  progress?: ProgressTurn[]
  /** The agent's task list, as its latest plan left it. */
  tasks?: ProgressTask[]
  artifacts?: Artifact[]
  artifactsLoading?: boolean
  changes?: FileChange[]
  pr?: { url: string; number?: number; state?: PrStatusState }
  /** A supplied PR view, for hosts that already have it. */
  pullRequest?: PullRequestPanelData
  /** A hook reading any of the session's pull requests live by url (stable across renders); without it they show their link only. */
  usePullRequest?: (url: string) => PullRequestPanelData | undefined
  prefetchPullRequest?: (url: string) => void
  /** The dev servers the agent showed: running previews, tiles in Artifacts that open in place. */
  previews?: PreviewServer[]
  /** The agent's own computer, streamed live in the Computer tab. */
  computer?: ComputerSource
  /** Local macOS Xcode iOS Simulator, streamed live in the iPhone tab. */
  simulator?: SimulatorSource
  /** The session runs on the owner's computer (docs/local-dorks.md): it has no screen of its own to stream. */
  local?: boolean
  /** The pull requests the session has (it opened them, or the agent or the owner subscribed; merged and closed ones too): each gets a tab. */
  subscriptions?: SubscriptionView[]
  /** The repositories in the session's sandbox, browsed and edited in the Files tab. */
  workspace?: WorkspaceSource
  /** The chat's transcript as loaded, for a subagent's tab (`agent:<call id>`), which draws its chat from it. */
  transcript?: Block[]
  transcriptLoading?: boolean
  /** Reads a file the agent linked in a message from the session's box, for its tab (`file:<path>`). */
  openFile?: (path: string) => Promise<OpenedFile>
}

/** A panel Chat details can show in a tab. */
export type Panel = 'progress' | 'artifacts' | 'changes' | 'files' | 'computer' | 'simulator'
/**
 * An open tab: a panel, a pull request (by url: a session can hold several), a file the agent linked (by its path as written), a
 * subagent's chat (by its call's id) or a New tab. `changes` is the checkout's diff against its fork point, uncommitted edits included,
 * with or without a PR.
 */
export type TabKey = Panel | `pr:${string}` | `file:${string}` | `agent:${string}` | `new:${string}` | `side:${string}` | `side-draft:${string}`

export const PANELS: Panel[] = ['progress', 'artifacts', 'changes', 'files', 'computer', 'simulator']
export const PANEL_LABEL: Record<Panel, string> = { progress: 'Progress', artifacts: 'Artifacts', changes: 'Changes', files: 'Files', computer: 'Computer', simulator: 'iPhone' }

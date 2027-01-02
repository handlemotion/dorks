import { useErrorToast } from '../lib/errorToast'
import { faceSeedOf } from '../lib/faceSeed'
import { DorkFace } from './DorkFace'
import { faceRestState } from './DorkIcon'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode, type RefObject } from 'react'
import type { Block } from '@dorks/shared'
import { ARTIFACT_TOOL, CARD_TOOL, claudeModelChoices, SILENT_REPLY, type AgentModelChoice } from '@dorks/shared'
import { isWakeNotice, withoutSettledCards } from '../lib/chatWork'
import { ApiError } from '@dorks/client'
import { errorMessage, useConnection, useDork, useDorkEvents, useDorksClient } from '@dorks/client/react'
import { toast } from 'sonner'
import { MessageScroller, MessageScrollerContent, MessageScrollerProvider, MessageScrollerViewport } from '@dorks/ui/message-scroller'
import { AgentStatus, DorkTyping, dorkTyping } from './AgentStatus'
import type { ThreadAvatarOf } from './ThreadAvatar'
import { AttentionPill, useAttention } from './AttentionPill'
import { ChatMessages, OpenPullRequest, OpenSession, PauseAnswerFollow, ReferenceHome, SendControls } from './ChatBlock'
import { isPreviewShow, ShownPreviews } from './PreviewCard'
import { setupCardNeed } from './SetupCard'
import { ChatToc } from './ChatToc'
import { DesktopComposerSection, restoreAttachments } from './DesktopComposerSection'
import { TopFade, threadEdges, useSlidingFade } from './TopFade'
import { withImages, type AttachedImage, type ModelPicker } from '../lib/composerTypes'
import { LocalAccessProvider } from './LocalRequest'
import { QueuedMessages } from './QueuedMessages'
import { SEND_KEY } from './Reply'
import { getDraft, putBack, useDraftSetter } from '../lib/draft'
import { rememberModel } from '../lib/lastModel'
import { usePhoneThread } from '../phone/context'
import { PhoneComposer } from '../phone/composer'
import { PhoneJump } from '../phone/jump'
import { PhonePull } from '../phone/pull'
import { glideSend } from '../phone/viewport'
import { usePending } from '../lib/pending'
import { PanelLoader } from '@dorks/ui/dork-loader'
import { localImageUrl, showLocally, uploadOnce } from '../lib/localImages'
import { parseReply, withReply, type Reply } from '../lib/reply'
import { currentStep, subagents } from '../lib/progress'
import { composerPlaceholder, screenChrome, type ScreenChrome } from '../lib/screenKind'

export type DorkView = NonNullable<ReturnType<typeof useDork>>

/** A machine that never started wrote nothing in the transcript: the server says why (dork.error). */
const problemOf = (problem: string | undefined, dork: DorkView, state: DorkView['state']) => problem ?? (state === 'error' ? dork.error : undefined)

type SendWith = (deliver: (message: string) => Promise<unknown>) => (images: AttachedImage[]) => Promise<boolean>

/**
 * A turn is running or about to: the server says so, or a message just went out from here and the thread already shows the agent
 * starting (`shownState`) while the server's state is still on its way. Instant send frees the composer at once, so ⌥ Enter in that
 * moment queues like it does a second later, instead of sending a turn of its own because the session still reads idle.
 */
export const turnUnderway = (state: DorkView['state'], awaitingReply: boolean, resizing?: DorkView['resizing']) =>
  awaitingReply || !!resizing || state === 'working' || state === 'creating' || state === 'waking'

/**
 * Steering and the queue. While a turn is running (or about to), Enter sends now: the message goes into the running turn and the
 * agent reads it at once. ⌥ Enter (Alt Enter), or ⌘ Enter without a mention, queues it for when the turn ends.
 * Queued messages show at the top of the composer, each with a grip to reorder it, Send now (which stops the running turn so the
 * message goes next), and Remove, which takes it back into the composer (`restore`) instead of
 * dropping it.
 */
function useQueueControls(dork: DorkView, canReply: boolean, awaitingReply: boolean, sendWith: SendWith, restore: (text: string) => void) {
  const { actions } = useDorksClient()
  const action = usePending()
  const phone = usePhoneThread()
  const busy = canReply && turnUnderway(dork.state, awaitingReply, dork.resizing)
  const queue = dork.queue ?? []
  return {
    placeholder: busy ? (phone ? 'Steer the agent or queue a message' : `Enter to send now, ${ALT_KEY} Enter to queue`) : undefined,
    onQueue: busy ? sendWith((message) => actions.queueMessage(dork.id, message)) : undefined,
    queued:
      queue.length > 0 ? (
        <QueuedMessages
          queue={queue}
          disabled={action.pending || !canReply}
          onSend={(id) => void action.run(() => actions.takeQueued(dork.id, id, true))}
          onRemove={(q) =>
            void action.run(async () => {
              if (await actions.takeQueued(dork.id, q.id, false)) restore(q.text)
            })
          }
          onReorder={(ids) => void action.run(() => actions.reorderQueue(dork.id, ids))}
        />
      ) : undefined,
  }
}

/** Apple platforms write ⌥; the rest Alt. */
const ALT_KEY = SEND_KEY === '⌘' ? '⌥' : 'Alt'

const RESTORED_IMAGE = /!\[([^\]]*)\]\(\s*dorks-image:([0-9a-f]{32})\s*\)/g
const IMAGE_REF = /^dorks-image:([0-9a-f]{32})$/

/** Keys that scroll a focused transcript. */
const SCROLL_KEYS = new Set(['ArrowUp', 'PageUp', 'Home'])

/**
 * The top of a transcript with older messages: they come in on their own once the reader scrolls within a couple of screens of it, so
 * scrolling up rarely meets the end (the scroller keeps the view in place as they come in). Only the reader's own scrolling (wheel,
 * touch, keys) brings them, or a transcript too short to scroll: opening a chat renders only its newest messages, and a jump (the
 * message index) lands where it aimed instead of being pushed away by what loads above it; the scroll keys count as scrolling. While a
 * page comes from the server, the thread's face (the dork's ball, or the worker's face alone) pulses in its place, with no words. Its
 * slot keeps one height whether the face shows or not, so nothing moves under the reader.
 */
function LoadOlder({
  loading,
  paused,
  shown,
  phone,
  onLoad,
  avatar,
}: {
  loading: boolean
  /** A read failed: no automatic loads until the feed's own retry succeeds. */ paused: boolean
  /** How many blocks are drawn: re-checks underfilled viewports after each step up. */ shown: number
  phone: boolean
  onLoad: () => void
  avatar: ThreadAvatarOf
}) {
  const ref = useRef<HTMLDivElement>(null)
  const load = useRef(onLoad)
  const loadingRef = useRef(loading)
  useEffect(() => {
    load.current = onLoad
    loadingRef.current = loading
  })
  // Kept in a ref so continuous touch drags and iOS momentum scrolls survive React renders without losing state mid-gesture.
  const state = useRef({
    intentUntil: -Infinity,
    touchY: null as number | null,
    lastScrollTop: 0,
    lastLoadAt: -Infinity,
    requestedWhileLoading: false,
  })
  const fillShortRef = useRef<() => void>(() => {})

  useEffect(() => {
    if (!loading) state.current.requestedWhileLoading = false
  }, [loading])

  useEffect(() => {
    const node = ref.current
    const viewport = node?.closest<HTMLElement>('[data-slot="message-scroller-viewport"]')
    if (paused || !node || !viewport) return
    const st = state.current
    st.lastScrollTop = viewport.scrollTop
    const margin = phone ? 900 : 1200

    const shortViewport = () => viewport.clientHeight > 0 && viewport.scrollHeight <= viewport.clientHeight

    const request = () => {
      if (loadingRef.current) {
        if (st.requestedWhileLoading) return
        st.requestedWhileLoading = true
        load.current()
        return
      }
      const now = performance.now()
      if (now - st.lastLoadAt < 80) return
      st.lastLoadAt = now
      load.current()
    }

    const maybeLoad = () => {
      if (shortViewport()) {
        request()
        return
      }
      // Measure synchronously from scrollTop rather than async IntersectionObserver state so a prepend that shifts scrollTop
      // back past `margin` never chain-fires a second load.
      if (viewport.scrollTop > margin) return
      if (performance.now() > st.intentUntil) return
      request()
    }

    fillShortRef.current = () => {
      if (shortViewport()) request()
    }

    const markUpwardIntent = () => {
      // Generous window so iOS momentum deceleration carries into the preload margin without stalling at the top.
      st.intentUntil = performance.now() + 2000
      maybeLoad()
    }

    const onTouchStart = (e: Event) => {
      const t = (e as TouchEvent).touches?.[0]
      st.touchY = t ? t.clientY : null
    }
    const onTouchMove = (e: Event) => {
      const t = (e as TouchEvent).touches?.[0]
      if (!t) return
      if (st.touchY === null) {
        st.touchY = t.clientY
        return
      }
      const dy = t.clientY - st.touchY
      if (dy >= 8) {
        // Dragging finger down scrolls up toward older messages.
        st.touchY = t.clientY
        markUpwardIntent()
      } else if (dy <= -8) {
        // Dragging finger up scrolls down toward newer messages.
        st.touchY = t.clientY
        st.intentUntil = -Infinity
      }
    }
    const onTouchEnd = () => {
      st.touchY = null
    }
    const onWheel = (e: Event) => {
      const we = e as WheelEvent
      if (we.deltaY < 0) markUpwardIntent()
      else if (we.deltaY > 0) st.intentUntil = -Infinity
    }
    const onKeyDown = (e: Event) => {
      const ke = e as KeyboardEvent
      if (SCROLL_KEYS.has(ke.key) || (ke.key === ' ' && ke.shiftKey)) markUpwardIntent()
    }
    const onScroll = () => {
      const top = viewport.scrollTop
      const prev = st.lastScrollTop
      st.lastScrollTop = top
      if (top < prev - 0.5) {
        // Still actively gliding upward (including iOS momentum after touchend): keep intent alive and load ahead of the top.
        if (performance.now() <= st.intentUntil) {
          st.intentUntil = performance.now() + 1500
          maybeLoad()
        }
      } else if (top > prev + 4 && top > 0 && !viewport.hasAttribute('data-preserving-history')) {
        // User scrolled back down (ignore useKeepPlace prepend shifts and top rubber-band recovery).
        st.intentUntil = -Infinity
      }
    }

    const observer = new IntersectionObserver(
      (seen) => {
        if (seen.some((e) => e.isIntersecting)) maybeLoad()
      },
      { root: viewport, rootMargin: `${margin}px 0px 0px 0px` },
    )
    observer.observe(node)
    viewport.addEventListener('touchstart', onTouchStart, { passive: true })
    viewport.addEventListener('touchmove', onTouchMove, { passive: true })
    viewport.addEventListener('touchend', onTouchEnd, { passive: true })
    viewport.addEventListener('touchcancel', onTouchEnd, { passive: true })
    viewport.addEventListener('wheel', onWheel, { passive: true })
    viewport.addEventListener('keydown', onKeyDown, { passive: true })
    viewport.addEventListener('scroll', onScroll, { passive: true })
    maybeLoad()
    return () => {
      observer.disconnect()
      viewport.removeEventListener('touchstart', onTouchStart)
      viewport.removeEventListener('touchmove', onTouchMove)
      viewport.removeEventListener('touchend', onTouchEnd)
      viewport.removeEventListener('touchcancel', onTouchEnd)
      viewport.removeEventListener('wheel', onWheel)
      viewport.removeEventListener('keydown', onKeyDown)
      viewport.removeEventListener('scroll', onScroll)
    }
  }, [paused, phone])

  // Re-check short viewports once a batch renders so underfilled threads keep filling until scrollable.
  useEffect(() => {
    if (!paused && !loading) fillShortRef.current()
  }, [paused, shown, loading])

  return (
    <div ref={ref} className="flex h-8 items-center justify-center" data-testid="load-older">
      {loading && (
        <span role="status" aria-label="Loading older messages" className="flex animate-pulse" data-testid="older-loading">
          <DorkFace state={avatar.state ?? 'awake'} seed={avatar.seed} fill={avatar.worker ? 'ball' : 'none'} size={20} />
        </span>
      )}
    </div>
  )
}

export const AGENT_NAMES: Record<DorkView['provider'], string> = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode', antigravity: 'Antigravity', devin: 'Devin', pi: 'Pi' }

/** The model menu for a running session: Claude's models, the ones OpenCode's providers offer, Antigravity's, or the ChatGPT plan's for Codex. */
export function claudePicker(dork: DorkView, fallback: AgentModelChoice[] | undefined, onChange: ModelPicker['onChange']): ModelPicker | undefined {
  // A pi dork's model is the server's (PI_BRAIN_MODEL): nothing to pick.
  if (dork.provider === 'pi') return undefined
  if (dork.provider === 'codex')
    return {
      choices: dork.modelChoices ?? [],
      model: dork.codexModel?.model,
      effort: dork.codexModel?.effort,
      active: { model: dork.agentModel, effort: dork.agentEffort },
      onChange,
    }
  return {
    // Claude: the session's own list, else the account's, else its known current models (a cloud session reports none before it runs).
    choices: dork.provider === 'claude' ? claudeModelChoices(dork.modelChoices?.length ? dork.modelChoices : fallback) : (dork.modelChoices ?? []),
    model: dork.model,
    effort: dork.effort,
    fast: dork.fast,
    active: { model: dork.agentModel, effort: dork.agentEffort },
    onChange,
  }
}

/**
 * Visible units drawn when a chat opens (cut at a user message when one is near), and how many more each step up adds. Mounting the
 * blocks is most of what opening a chat costs: 30 instead of 60 cut the longest frame of an open by a fifth (`pnpm --filter @dorks/web bench:desktop`).
 */
const WINDOW = 30
const WINDOW_STEP = 30
const PHONE_WINDOW = 18
const PHONE_WINDOW_STEP = 15
const PHONE_DORK_WINDOW = 24
const PHONE_DORK_WINDOW_STEP = 24

const INLINE_CARD_KINDS = new Set<Block['kind']>(['user', 'question', 'input', 'approval', 'local', 'vault', 'routine', 'build', 'buildRun', 'verificationRun', 'ship'])

function isVisibleDorkTool(b: Extract<Block, { kind: 'tool' }>): boolean {
  return (isPreviewShow(b.name) && b.status === 'ok') || b.name === ARTIFACT_TOOL || (b.name === CARD_TOOL && b.status !== 'error') || Boolean(setupCardNeed(b))
}

function isVisibleBlock(b: Block, working: boolean, look: ThreadLook): boolean {
  if (INLINE_CARD_KINDS.has(b.kind)) return true
  if (b.kind === 'assistant') return Boolean(b.text.trim()) && !SILENT_REPLY.test(b.text)
  if (look === 'messages') {
    if (b.kind === 'crew') return b.direction === 'in'
    if (b.kind === 'turn') return b.outcome === 'stopped'
    if (b.kind === 'notice') return b.level === 'error'
    if (b.kind === 'tool') return isVisibleDorkTool(b)
    return false
  }
  if (b.kind === 'crew' || b.kind === 'turn') return true
  if (b.kind === 'notice') return (!b.hook && b.level === 'error') || isWakeNotice(b)
  if (b.kind === 'tool') return !working
  return false
}

/**
 * Whether `blocks[from..end)` contains at least one block that renders visible transcript content.
 * In `messages` look (dork chats), hidden tool calls, done-turn markers, outgoing crew handoffs, silent replies and passive notices
 * draw nothing; in `transcript` look, trailing tool calls are omitted while working in favor of the status line.
 */
export function hasVisibleTranscriptBlock(blocks: readonly Block[], from: number, end: number, working: boolean, look: ThreadLook = 'transcript'): boolean {
  for (let i = from; i < end; i++) {
    if (isVisibleBlock(blocks[i]!, working, look)) return true
  }
  return false
}

/**
 * Whether `blocks[i]` counts as a visible display unit when sizing a render window.
 * - In `messages` look, skips hidden dork tools/turns/notices/silent replies and intermediate narration followed by a tool call.
 * - In `transcript` look, collapses consecutive tool calls into 1 unit (WorkGroup folds them into one line) and ignores `done` turn markers.
 */
function isCountedUnit(blocks: readonly Block[], i: number, working: boolean, look: ThreadLook): boolean {
  const b = blocks[i]!
  if (!isVisibleBlock(b, working, look)) return false
  if (look === 'messages') {
    if (b.kind === 'assistant' && blocks[i + 1]?.kind === 'tool') return false
    return true
  }
  if (b.kind === 'turn' && b.outcome !== 'stopped') return false
  if (b.kind === 'tool' && blocks[i + 1]?.kind === 'tool') return false
  return true
}

function countVisibleUnits(blocks: readonly Block[], from: number, end: number, working: boolean, look: ThreadLook): number {
  let count = 0
  for (let i = from; i < end; i++) {
    if (isCountedUnit(blocks, i, working, look)) count++
  }
  return count
}

/**
 * Where a window of at least `size` visible units ending at `end` starts: prefers cutting at the user message that opens its oldest
 * turn if one comes within a few more visible units. If that slice would render no visible messages (e.g. a working turn with dozens
 * of tool calls, or a dork turn with hidden tools), keep scanning back so the thread never opens blank or steps 0px.
 */
export function windowStart(blocks: Block[], end: number, size: number, working = false, look: ThreadLook = 'transcript'): number {
  if (end <= 0) return 0
  let units = 0
  let min = end
  for (let i = end - 1; i >= 0; i--) {
    min = i
    if (isCountedUnit(blocks, i, working, look)) {
      units++
      if (units >= size) break
    }
  }
  if (min <= 0) return 0
  const maxExtra = Math.max(6, Math.ceil(size / 2))
  let extra = 0
  for (let i = min; i >= 0; i--) {
    if (blocks[i]!.kind === 'user') return i
    if (isCountedUnit(blocks, i, working, look)) {
      extra++
      if (extra > maxExtra) break
    }
  }
  if (!hasVisibleTranscriptBlock(blocks, min, end, working, look)) {
    for (let i = min - 1; i >= 0; i--) if (blocks[i]!.kind === 'user') return i
    for (let i = min - 1; i >= 0; i--) if (hasVisibleTranscriptBlock(blocks, i, i + 1, working, look)) return i
  }
  return min
}

function windowSizing(phone: boolean, look: ThreadLook): { size: number; step: number } {
  if (!phone) return { size: WINDOW, step: WINDOW_STEP }
  return look === 'messages' ? { size: PHONE_DORK_WINDOW, step: PHONE_DORK_WINDOW_STEP } : { size: PHONE_WINDOW, step: PHONE_WINDOW_STEP }
}

function resolveWindow(blocks: Block[], first: string | undefined, size: number, working: boolean, look: ThreadLook) {
  const pinned = first === undefined ? -1 : blocks.findIndex((b) => b.id === first)
  const rawFrom = pinned >= 0 ? pinned : windowStart(blocks, blocks.length, size, working, look)
  const rawVisible = hasVisibleTranscriptBlock(blocks, rawFrom, blocks.length, working, look)
  const resetPinned = pinned >= 0 && rawFrom > 0 && !rawVisible
  // If a previously pinned start now leaves only invisible trailing tools (e.g. after older history prepends or a turn resumes), fall back to an unpinned visible window.
  const from = resetPinned ? windowStart(blocks, blocks.length, size, working, look) : rawFrom
  const hasVisible = resetPinned ? hasVisibleTranscriptBlock(blocks, from, blocks.length, working, look) : rawVisible
  return { pinned, resetPinned, from, hasVisible, startId: blocks[from]?.id }
}

/**
 * The part of the transcript that is drawn. Mounting a message is the dear part (markdown, highlighted code, images), so a chat opens
 * with only its newest blocks, and older ones are drawn a step at a time as the reader scrolls up to them: from memory first, then
 * from the server. The next page is fetched ahead, while the chat is idle and again as the buffered visible messages shrink, so
 * scrolling up rarely waits on it. The window is pinned by its first block, so new messages at the end never push the oldest drawn
 * one out from under the reader.
 */
function useTranscriptWindow(
  blocks: Block[],
  canLoadMore: boolean,
  loadingMore: boolean,
  failed: boolean,
  loadMore: () => void,
  viewport: RefObject<HTMLDivElement | null>,
  phone: boolean,
  working: boolean,
  look: ThreadLook,
) {
  const { size, step } = windowSizing(phone, look)
  const [first, setFirst] = useState<string>()
  const requested = useRef(false)
  const load = useRef(loadMore)
  useEffect(() => {
    load.current = loadMore
  })
  const { pinned, resetPinned, from, hasVisible, startId } = resolveWindow(blocks, first, size, working, look)
  const keepPlace = useKeepPlace(viewport, startId)
  useEffect(() => {
    const pinId = startId && !startId.startsWith('pending-') && hasVisible ? startId : undefined
    if (resetPinned) setFirst(pinId)
    else if (pinned < 0 && pinId) setFirst(pinId)
  }, [pinned, resetPinned, startId, hasVisible])
  // When the newest page has only invisible trailing tool calls, pull older history immediately so the prompt and prior messages appear without waiting for idle or scroll.
  const needVisibleHistory = blocks.length > 0 && !hasVisible && canLoadMore && !loadingMore && !failed
  useEffect(() => {
    if (needVisibleHistory) load.current()
  }, [needVisibleHistory, blocks.length])
  // Keep the next page in flight while fewer than a couple of visible steps remain buffered in memory above `from`.
  // Including `!loadingMore` ensures prefetching continues automatically if a tool-heavy page added few visible messages.
  const hiddenVisible = useMemo(() => countVisibleUnits(blocks, 0, from, working, look), [blocks, from, working, look])
  const shouldPrefetch = !needVisibleHistory && !loadingMore && hiddenVisible <= (phone ? 2 * step : step) && canLoadMore && !failed
  useEffect(() => {
    if (!shouldPrefetch) return
    const delay = phone ? 120 : 300
    const idle = window.requestIdleCallback ?? ((fn: () => void) => window.setTimeout(fn, delay))
    const cancel = window.cancelIdleCallback ?? window.clearTimeout
    const handle = idle(() => load.current(), { timeout: delay })
    return () => cancel(handle)
  }, [shouldPrefetch, phone])
  const prepend = () => {
    keepPlace()
    const next = windowStart(blocks, from, step, working, look)
    setFirst(blocks[next].id)
  }
  useLayoutEffect(() => {
    if (!requested.current || loadingMore) return
    if (from > 0 && hasVisibleTranscriptBlock(blocks, 0, from, working, look)) {
      requested.current = false
      prepend()
      return
    }
    // The fetched page contained only invisible events (e.g. hidden dork tool/status activity): keep pulling until visible messages arrive.
    if (canLoadMore && !failed) {
      load.current()
      return
    }
    requested.current = false
    if (from > 0) prepend()
  })
  const showOlder = () => {
    if (from > 0) {
      if (hasVisibleTranscriptBlock(blocks, 0, from, working, look) || !canLoadMore || failed) {
        return prepend()
      }
      // Buffered blocks above `from` are all invisible: advance past them and immediately fetch older visible history.
      requested.current = true
      prepend()
      loadMore()
      return
    }
    // A scroll at the end of the cache also reveals the incoming page. Capture its anchor when it arrives.
    requested.current = true
    loadMore()
  }
  /** Draws the transcript down from a little above block `index`, so it can be scrolled to. */
  const reveal = (index: number) => {
    if (index < from) setFirst(blocks[windowStart(blocks, index, 20, working, look)].id)
  }
  return { from, hasVisible, hasOlder: from > 0 || canLoadMore, showOlder, reveal }
}

/**
 * Restores the visible message's offset in the same commit that prepends history. An agent entry can grow above the reader
 * within a turn, and a run of bubbles grows at its top when the message before it arrives and joins the run, so prefer the
 * individual message or bubble (`data-transcript-anchor`) the reader sees.
 */
function useKeepPlace(viewport: RefObject<HTMLDivElement | null>, startId: string | undefined) {
  const place = useRef<{ row: HTMLElement; id: string; top: number; text?: { id: string; top: number } }>(undefined)
  useLayoutEffect(() => {
    const kept = place.current
    place.current = undefined
    const el = viewport.current
    if (!kept || !el) return
    const text = kept.text && el.querySelector<HTMLElement>(`[data-transcript-anchor="${CSS.escape(kept.text.id)}"]`)
    const row = kept.row.isConnected ? kept.row : el.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(kept.id)}"]`)
    const anchor = text || row
    const content = el.firstElementChild
    if (!anchor || !content) return

    // Code highlighting, images and offscreen rows can all change height after the first layout.
    // Hold the same offset through those resizes until the reader scrolls again.
    const top = text && kept.text ? kept.text.top : kept.top
    let restored = el.scrollTop
    const restore = (): void => {
      if (!anchor.isConnected) return release()
      const shift = anchor.getBoundingClientRect().top - el.getBoundingClientRect().top - top
      if (Math.abs(shift) > 0.5) el.scrollTop += shift
      restored = el.scrollTop
    }
    const onScroll = () => {
      if (Math.abs(el.scrollTop - restored) > 1) release()
    }
    const observer = new ResizeObserver(restore)
    const inputs = ['wheel', 'touchmove', 'pointerdown', 'keydown'] as const
    const release = () => {
      observer.disconnect()
      el.removeAttribute('data-preserving-history')
      el.removeEventListener('scroll', onScroll)
      for (const input of inputs) el.removeEventListener(input, release)
    }
    el.setAttribute('data-preserving-history', '')
    restore()
    observer.observe(content)
    el.addEventListener('scroll', onScroll, { passive: true })
    for (const input of inputs) el.addEventListener(input, release, { passive: true })
    return release
  }, [viewport, startId])
  /** Notes the message at the top of the view, before a step up draws more above it. */
  return () => {
    const el = viewport.current
    if (!el) return
    const edge = el.getBoundingClientRect().top
    const rows = el.querySelectorAll<HTMLElement>('[data-message-id]')
    let lo = 0
    let hi = rows.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (rows[mid].getBoundingClientRect().bottom > edge) hi = mid
      else lo = mid + 1
    }
    const row = rows[lo]
    if (!row?.dataset.messageId) return
    const text = [...row.querySelectorAll<HTMLElement>('[data-transcript-anchor]')].find((item) => item.getBoundingClientRect().bottom > edge)
    place.current = {
      row,
      id: row.dataset.messageId,
      top: row.getBoundingClientRect().top - edge,
      text: text?.dataset.transcriptAnchor ? { id: text.dataset.transcriptAnchor, top: text.getBoundingClientRect().top - edge } : undefined,
    }
  }
}

/** A subagent line opens the agent's chat, else its call in Progress, else nothing. */
const agentOpener = (openAgent?: (id: string) => void, openSteps?: (keys: string[]) => void) => openAgent ?? (openSteps && ((id: string) => openSteps([id])))

/** The error that put the Dork in error is said once, in red on the status line, not as its own row above it. */
function splitProblem<B extends { kind: string }>(all: B[], state: string | undefined): { blocks: B[]; problem?: string } {
  const last = all.at(-1) as (B & { level?: string; text?: string }) | undefined
  if (state !== 'error' || last?.kind !== 'notice' || last.level !== 'error') return { blocks: all }
  return { blocks: all.slice(0, -1), problem: last.text }
}

/** The end of the thread: a dork's typing dots, a worker's status line ("Claude is working", its step and clock). Never the other's. */
export function ThreadEnd({ end, avatar, ...status }: ComponentProps<typeof AgentStatus> & { end: ScreenChrome['end']; avatar: ThreadAvatarOf }) {
  return end === 'typing' ? <DorkTyping {...status} avatar={avatar} /> : <AgentStatus {...status} seed={avatar.seed} />
}

type ThreadLook = ScreenChrome['look']
/** A transcript's text lines up with the composer's text (20px out, plus 1px border and 12px field inset); a dork's bubbles reach the composer's own edges, past the left rail that holds the dork's ball (`--thread-rail`; ChatBlock and the composer both leave it). */
const CONTENT_GAP: Record<ThreadLook, string> = { messages: '[--thread-gap:0.75rem] px-5', transcript: 'px-[33px]' }
/** A worker in a dork's narrow panel (or the phone): the panel already sits in from the window, so its transcript runs close to the panel's edges. */
const COMPACT_GAP = 'px-3'
const contentGap = (look: ThreadLook, compact?: boolean) => (compact && look === 'transcript' ? COMPACT_GAP : CONTENT_GAP[look])

/**
 * The face in a dork's message thread's left rail: this dork's, as the sidebar draws it (a worker's, it has a parent, is the face
 * without the ball), and whether the typing dots follow the messages (they carry the face, so the last run does not).
 */
function useThreadFace(dork: DorkView, state: DorkView['state'], chrome: ScreenChrome, live: ComponentProps<typeof AgentStatus>['live'], outcome: ComponentProps<typeof AgentStatus>['outcome']) {
  const worker = chrome.kind === 'worker'
  const messages = chrome.end === 'typing'
  // Its face as its ball shows it at rest: a failed dork's messages carry the red face its ball and pill do.
  const rest = faceRestState(dork.state)
  const avatar = useMemo<ThreadAvatarOf>(() => ({ seed: faceSeedOf(dork), worker, state: rest }), [dork.id, dork.faceSeed, worker, rest])
  return { avatar, typing: messages && dorkTyping(state, live, outcome) }
}

/** Lean phone session controls: skips unused settings/runtime-switch fetches on every chat open. */
function usePhoneSessionControls(dork: DorkView, canReply: boolean) {
  const { actions } = useDorksClient()
  const stop = usePending()
  const modelSwitch = usePending()
  const picker = claudePicker(
    dork,
    undefined,
    (model, effort, fast) =>
      void modelSwitch.run(async () => {
        await actions.chooseModel(dork.id, model ?? null, effort ?? null, fast)
        if (model && dork.provider !== 'opencode') rememberModel({ provider: dork.provider ?? 'claude', model, effort, fast })
      }),
  )
  const onStop = dork.state === 'working' && !stop.pending && canReply ? () => void stop.run(() => actions.interrupt(dork.id)) : undefined
  return { picker, onStop }
}

function PhoneComposerSection({
  dork,
  chrome,
  viewport,
  canReply,
  reply,
  setReply,
  queueing,
  sendNow,
}: {
  dork: DorkView
  chrome: ScreenChrome
  viewport: RefObject<HTMLDivElement | null>
  canReply: boolean
  reply: Reply | undefined
  setReply: (reply: Reply | undefined) => void
  queueing: ReturnType<typeof useQueueControls>
  sendNow: (images: AttachedImage[]) => Promise<boolean> | undefined
}) {
  const { picker, onStop } = usePhoneSessionControls(dork, canReply)
  return (
    <PhoneComposer
      dorkId={dork.id}
      transcript={viewport}
      placeholder={composerPlaceholder(chrome, dork.title, queueing.placeholder) ?? 'Ask anything'}
      disabled={!canReply}
      provider={dork.provider ?? 'claude'}
      picker={picker}
      reply={reply}
      onClearReply={() => setReply(undefined)}
      queued={queueing.queued}
      onSend={async (images) => (await sendNow(images)) ?? true}
      onQueue={queueing.onQueue}
      onStop={onStop}
    />
  )
}

/** Sent and not yet answered: the agent shows as starting at once, before the server's state catches up. */
const shownState = (state: DorkView['state'], awaitingReply: boolean): DorkView['state'] => (awaitingReply && state === 'idle' ? 'working' : state)

/**
 * Sends now, without waiting on the network: the message is in the thread and the composer empty in this same frame. Attachments
 * still uploading show from their local copies and the message goes once they are up. A refused message stays in the thread,
 * marked, with Retry and Delete; the composer is free all along. `/btw` takes the side chat's way (`sendWith`).
 */
function useInstantSend(
  dork: DorkView,
  canReply: boolean,
  reply: Reply | undefined,
  setReply: (reply: Reply | undefined) => void,
  setText: (text: string) => void,
  sendWith: SendWith,
  onBeforeSend?: () => void,
) {
  const { actions } = useDorksClient()
  const { send, retry, discard } = useDorkEvents(dork.id)
  const sendNow = (images: AttachedImage[]): Promise<boolean> | undefined => {
    const sent = getDraft(dork.id)
    if (dork.provider !== 'devin' && sideChatPrompt(sent) !== undefined) return sendWith(send)(images)
    onBeforeSend?.()
    const quoted = reply
    setText('')
    setReply(undefined)
    for (const i of images) if (i.preview) showLocally(i.id, i.preview)
    const uploads = images.map((i) => i.ready && uploadOnce(i, actions.uploadImage))
    const prepare = uploads.some(Boolean)
      ? async () => {
          const ids = await Promise.all(images.map((i, n) => uploads[n]?.() ?? Promise.resolve(i.id)))
          ids.forEach((id, n) => images[n].preview && showLocally(id, images[n].preview))
          return withReply(
            quoted,
            withImages(
              sent,
              images.map((i, n) => ({ id: ids[n], name: i.name })),
            ),
          )
        }
      : undefined
    send(withReply(quoted, withImages(sent, images)), { prepare }).catch(toastRefusal)
  }
  const sendControls = useMemo(
    () =>
      canReply
        ? {
            retry: (id: string) => void retry(id).catch(toastRefusal),
            discard: (id: string) => void discard(id),
          }
        : undefined,
    [canReply, retry, discard],
  )
  return { sendNow, sendControls }
}

/** A message the server refused says why; one that never reached it says so in the thread alone (Not Sent, Retry). */
const toastRefusal = (e: unknown) => {
  if (!(e instanceof ApiError && e.status === 0)) toast.error(errorMessage(e))
}

/** Why `/btw` could not start a side chat: a short title and what to do about it, shown in a toast. */
export class SideChatRefusal extends Error {
  constructor(
    title: string,
    readonly detail: string,
  ) {
    super(title)
  }
}

/** A refusal says itself; anything else (the sandbox's answer, the network) is the reason under a generic title. */
function toastSideChatError(e: unknown) {
  if (e instanceof SideChatRefusal) toast.error(e.message, { description: e.detail })
  else toast.error('Could not start the side chat', { description: errorMessage(e) })
}

function sideChatPrompt(text: string): string | undefined {
  const match = /^\s*\/btw(?:\s+|$)/.exec(text)
  return match ? text.slice(match[0].length).trim() : undefined
}

/**
 * A session's conversation: its transcript (the thread, light as everywhere: bubbles, then each turn's messages with its tool calls between them) and
 * the composer under it, with Stop, replies and the model menu. The page's chat and a dork's worker panel (CrewDetails) both use it;
 * `compact` is the panel's narrower column.
 * In the iPhone app the box is the app's own, under the thread, and PhoneComposer links it to the same sending, queue and model logic.
 */
/** The transcript, or the circle of dorks centred where it goes while its messages load (the header and the composer stay). */
function TranscriptBody({ loading, children }: { loading?: boolean; children: ReactNode }) {
  return loading ? <PanelLoader label="Loading messages" className="min-h-[50svh]" /> : children
}

export function SessionChat({
  dork,
  compact,
  onOpenSteps,
  onOpenAgent,
  onOpenPreview,
  onSendSideChat,
  onOpenSession,
  onOpenPr,
  loading: loadingMessages,
}: {
  dork: DorkView
  /** Its messages are still on their way: the circle of dorks shows where they go, under the header and over the composer. */
  loading?: boolean
  /** Opens one of the dork's sessions (a worker) beside the chat, from a crew line in its thread. */
  onOpenSession?: (id: string) => void
  onSendSideChat?: (text: string) => Promise<void>
  /** A worker drawn narrow (in a dork's panel, on the phone): close to the edges, no index. It never changes which kind of screen this is. */
  compact?: boolean
  /**
   * Opens Progress on these steps (none: just Progress). The thread's tool lines and the status line call it; without it (a worker in
   * a dork's panel, a narrow window) they are plain text.
   */
  onOpenSteps?: (keys: string[]) => void
  /** Opens a subagent's chat (by its call's id) in Chat details; without it a subagent line opens its call in Progress. */
  onOpenAgent?: (id: string) => void
  /** Opens a running preview (by URL) in Chat details; without it a preview card opens the page in a new tab. */
  onOpenPreview?: (url: string) => void
  /** Opens a pull request you mentioned where the app shows PRs (false: it cannot here, and GitHub opens); without it, GitHub. */
  onOpenPr?: (pr: { url: string; worker?: string }) => boolean
}) {
  const dorkId = dork.id
  const phone = usePhoneThread()
  // A dork is a dork everywhere (its page, a narrow window, the phone); a worker is a worker everywhere (its page, a dork's panel).
  const chrome = screenChrome(dork)
  const look = chrome.look
  const messages = look === 'messages'
  // A dork's header pill and composer float over its messages; the phone's are native, so there they keep their own room.
  const floating = messages && !phone
  const edges = threadEdges(floating, phone)
  const { actions } = useDorksClient()
  const { view, awaitingReply, canLoadMore, loadingMore, loadMore, refresh, error: eventsError, send, answerQuestion } = useDorkEvents(dorkId)
  // The composer's text is the session's draft (`lib/draft`), which the page also writes into (Chat details' "Ask for…" actions, a
  // picked element). Only the composer reads it as it changes: a keystroke does not redraw the transcript.
  useErrorToast(eventsError ? `Could not load messages: ${eventsError.message}. Retrying…` : undefined)
  const setText = useDraftSetter(dorkId)
  const [reply, setReply] = useState<Reply>()
  const { run, pending } = usePending()
  const { live } = useConnection()
  const state = shownState(dork.state, awaitingReply)
  const { avatar, typing } = useThreadFace(dork, state, chrome, live, view.lastOutcome)
  const agent = AGENT_NAMES[dork.provider]
  const canReply = !dork.archived
  /** Sends the composer's text (and reply) one way or the other; puts both back if the server refuses. */
  const sendWith: SendWith = (deliver: (message: string) => Promise<unknown>) => (images: AttachedImage[]) =>
    run(async () => {
      const sent = getDraft(dorkId)
      const quoted = reply
      setText('')
      setReply(undefined)
      try {
        const prompt = dork.provider === 'devin' ? undefined : sideChatPrompt(sent)
        if (prompt === undefined) {
          const uploaded = await Promise.all(images.map(async (i) => ({ id: i.ready ? await i.ready : i.id, name: i.name })))
          await deliver(withReply(quoted, withImages(sent, uploaded)))
        } else {
          try {
            if (!prompt) throw new SideChatRefusal('Add a question after /btw', 'Type what you want to ask, like “/btw why is this test slow?”')
            if (!onSendSideChat) throw new SideChatRefusal('Side chats are not available here', 'Open the chat on its own page to ask a side question.')
            if (images.length || quoted) throw new SideChatRefusal('/btw takes text only', 'Remove the attached images and the quoted reply, then send again.')
            await onSendSideChat(prompt)
          } catch (e) {
            setText(putBack(sent))
            setReply(quoted)
            toastSideChatError(e)
          }
        }
      } catch (e) {
        setText(putBack(sent))
        setReply(quoted)
        throw e
      }
    })
  /**
   * A queued message back in the composer: its words after what is already written, its images attached again, its reply in the
   * banner (when the composer has none; otherwise the quote stays in the text, so nothing is lost).
   */
  const restoreQueued = (text: string) => {
    const parsed = parseReply(text)
    const quoted = parsed.reply && !reply ? parsed.reply : undefined
    const images = [...parsed.body.matchAll(RESTORED_IMAGE)].map((m) => ({ id: m[2], name: m[1] || 'Image', preview: actions.imageUrl(m[2], 160) }))
    const body = parsed.body
      .replace(RESTORED_IMAGE, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
    const words = parsed.reply && !quoted ? withReply(parsed.reply, body) : body
    if (import.meta.env.MODE !== 'phone' && !phone) restoreAttachments(dorkId, images)
    if (quoted) {
      const id = quoted.kind === 'image' ? IMAGE_REF.exec(quoted.src)?.[1] : undefined
      setReply(id && quoted.kind === 'image' ? { ...quoted, src: actions.imageUrl(id) } : quoted)
    }
    if (words) setText((current) => [current.trimEnd(), words].filter(Boolean).join('\n\n'))
  }
  const viewport = useRef<HTMLDivElement>(null)
  const pendingSendTop = useRef<number | undefined>(undefined)
  const captureSendScroll = useCallback(() => {
    if (viewport.current) pendingSendTop.current = viewport.current.scrollTop
  }, [])
  const { sendNow, sendControls } = useInstantSend(dork, canReply, reply, setReply, setText, sendWith, captureSendScroll)
  const queueing = useQueueControls(dork, canReply, awaitingReply, sendWith, restoreQueued)
  const current = state === 'working' ? currentStep(view.blocks) : {}
  // A background subagent keeps running between turns, so its line stays while the session is idle too (not once the box is gone).
  const agents = useMemo(() => (dork.state === 'working' || dork.state === 'idle' ? subagents(view.blocks) : []), [dork.state, view.blocks])
  const liveBlocks = useMemo(() => withoutSettledCards(view.blocks), [view.blocks])
  const { blocks, problem } = splitProblem(liveBlocks, dork.state)
  const lastBlockId = view.blocks.at(-1)?.id
  // Expanding an answer is a reading action. Keep its header in view until new transcript content arrives.
  const [followPausedAt, setFollowPausedAt] = useState<string>()
  const pauseAnswerFollow = useCallback(() => setFollowPausedAt(lastBlockId), [lastBlockId])
  const { fade: topFade } = useSlidingFade(viewport)
  const transcript = useTranscriptWindow(blocks, canLoadMore, loadingMore, !!eventsError, loadMore, viewport, phone, state === 'working', look)
  const shown = useMemo(() => (transcript.from > 0 ? blocks.slice(transcript.from) : blocks), [blocks, transcript.from])
  const waitingForVisible = blocks.length > 0 && !transcript.hasVisible && canLoadMore && !eventsError
  // Smoothly glide the transcript up when a sent message commits, composing cleanly with any in-flight keyboard animation.
  useLayoutEffect(() => {
    const beforeTop = pendingSendTop.current
    if (beforeTop === undefined) return
    pendingSendTop.current = undefined
    glideSend(viewport.current, beforeTop)
  }, [lastBlockId])
  // The Needs action pill: what the agent waits on, and a jump to it (drawing it first when it is above the drawn window).
  const attention = useAttention(viewport, blocks, shown, transcript.reveal, Boolean(dork.needsAttention))
  const previews = useMemo(
    () => ({
      servers: (dork.previews ?? []).map((p) => ({ name: p.title ?? `Port ${p.port}`, url: p.url, port: p.port })),
      onOpen: onOpenPreview,
      session: { id: dork.id, agent, provider: dork.provider },
    }),
    [agent, dork.id, dork.previews, dork.provider, onOpenPreview],
  )
  return (
    <>
      <MessageScrollerProvider autoScroll={!followPausedAt || followPausedAt !== lastBlockId} defaultScrollPosition="end">
        {/* A container, so the message index can tell when the chat fills its column (ChatToc). */}
        <MessageScroller className={`@container/thread ${edges.scroller}`}>
          {/* No fade at the bottom edge: the published viewport masks it with scroll-fade-b; the last line stays fully drawn above the composer. */}
          <MessageScrollerViewport
            ref={viewport}
            preserveScrollOnPrepend={false}
            aria-label="Worker transcript"
            className={`mask-none! [scrollbar-gutter:auto]! [scrollbar-width:none]! ${edges.anchor} data-preserving-history:[overflow-anchor:none] [&::-webkit-scrollbar]:hidden`}
          >
            {/* Match the composer: 20px outer padding, 1px border, and 12px text inset. */}
            <MessageScrollerContent className={`mx-auto w-full max-w-(--chat-width) gap-(--thread-gap) ${contentGap(look, compact)} ${edges.content} [--card-inset:11px]`} data-testid="transcript">
              <TranscriptBody loading={loadingMessages || waitingForVisible}>
                {transcript.hasOlder && (
                  <LoadOlder loading={loadingMore && transcript.from === 0} paused={!!eventsError} shown={shown.length} phone={phone} onLoad={transcript.showOlder} avatar={avatar} />
                )}
                <LocalAccessProvider dorkId={dorkId} agent={agent}>
                  <ShownPreviews.Provider value={previews}>
                    <PauseAnswerFollow.Provider value={pauseAnswerFollow}>
                      <OpenSession.Provider value={onOpenSession}>
                        <OpenPullRequest.Provider value={onOpenPr}>
                          <ReferenceHome dorkId={dorkId} repo={dork.repo}>
                            <SendControls.Provider value={sendControls}>
                              <ChatMessages
                                look={look}
                                avatar={avatar}
                                typing={typing}
                                working={state === 'working'}
                                blocks={shown}
                                all={blocks}
                                imageUrl={localImageUrl(actions.imageUrl)}
                                agent={agent}
                                onOpenSteps={onOpenSteps}
                                onReply={canReply ? (quoted, draft) => setReply(draft ? { ...quoted, note: draft } : quoted) : undefined}
                                onReplySend={canReply ? (quoted, answer) => run(() => send(withReply(quoted, answer))) : undefined}
                                {...(canReply ? { onQuestionReply: answerQuestion, onCardReply: send } : {})}
                              />
                            </SendControls.Provider>
                          </ReferenceHome>
                        </OpenPullRequest.Provider>
                      </OpenSession.Provider>
                    </PauseAnswerFollow.Provider>
                  </ShownPreviews.Provider>
                </LocalAccessProvider>
                <ThreadEnd
                  end={chrome.end}
                  avatar={avatar}
                  // A worker's line names its agent ("Claude is working"): it is not a dork.
                  name={agent}
                  state={state}
                  live={live}
                  outcome={view.lastOutcome}
                  attention={attention.waiting}
                  tool={current.tool}
                  since={current.since}
                  problem={problemOf(problem, dork, state)}
                  macStage={dork.macStage}
                  resizing={dork.resizing}
                  waits={dork.waits}
                  onOpen={onOpenSteps && view.blocks.some((b) => b.kind === 'tool') ? () => onOpenSteps(current.tool ? [current.tool.id] : []) : undefined}
                  agents={agents}
                  onOpenAgent={agentOpener(onOpenAgent, onOpenSteps)}
                />
              </TranscriptBody>
            </MessageScrollerContent>
          </MessageScrollerViewport>
          <TopFade hidden={floating} {...topFade} />
          <ChatToc blocks={shown} hidden={!chrome.toc || compact} />
          {/* The scroll-to-end button, and the Needs action pill under it while the agent waits on something out of view. */}
          <AttentionPill viewport={viewport} id={attention.id} revision={shown} onJump={attention.jump} />
          <PhoneJump dorkId={dorkId} viewport={viewport} />
          <PhonePull dorkId={dorkId} avatar={avatar} viewport={viewport} disabled={transcript.hasOlder} onRefresh={refresh} />
        </MessageScroller>
      </MessageScrollerProvider>
      {import.meta.env.MODE === 'phone' || phone ? (
        <PhoneComposerSection dork={dork} chrome={chrome} viewport={viewport} canReply={canReply} reply={reply} setReply={setReply} queueing={queueing} sendNow={sendNow} />
      ) : (
        <DesktopComposerSection
          dork={dork}
          chrome={chrome}
          messages={messages}
          compact={compact}
          canReply={canReply}
          pending={pending}
          reply={reply}
          setReply={setReply}
          queueing={queueing}
          sendWith={sendWith}
          sendNow={sendNow}
          onSendSideChat={onSendSideChat}
        />
      )}
    </>
  )
}

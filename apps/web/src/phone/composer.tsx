import { useEffect, useEffectEvent, useRef, useState, type ReactNode, type RefObject } from 'react'
import type { ThreadAttachment, ThreadComposerState, ThreadResponse } from '../../../mobile/src/lib/threadProtocol'
import type { AttachedImage, ModelPicker } from '../components/ChatComposer'
import { ReplyBanner } from '../components/Reply'
import { getDraft, setDraft, useDraft } from '../lib/draft'
import type { Reply } from '../lib/reply'
import { postToHost } from './transport'

type ComposerMessage = Extract<ThreadResponse, { kind: 'draft' | 'send' | 'stop' | 'model' }>
type Uploaded = Extract<ThreadResponse, { kind: 'uploaded' }>
type Send = (images: AttachedImage[]) => Promise<boolean>

const events = new EventTarget()

/** What the iPhone app's native composer did: an edit, a send, Stop, a model picked, the upload of an image it sent finishing. */
export function receiveComposer(message: ComposerMessage | Uploaded) {
  if (message.kind === 'uploaded') settleUpload(message)
  else events.dispatchEvent(new CustomEvent('composer', { detail: message }))
}

/** The images the native composer sent before they had uploaded, by key, until `uploaded` says how each went. */
const uploads = new Map<string, { resolve: (id: string) => void; reject: (error: Error) => void }>()

function settleUpload({ key, id }: Uploaded) {
  const upload = uploads.get(key)
  uploads.delete(key)
  if (id) upload?.resolve(id)
  else upload?.reject(new Error('Could not upload the image'))
}

/**
 * A native attachment as the chat's: one still uploading shows from its bytes under a stand-in id, and `ready` resolves its real id
 * (the send waits for it; after a failure, Retry uploads it again from those bytes).
 */
function attached(image: ThreadAttachment): AttachedImage {
  if ('id' in image) return image
  const ready = new Promise<string>((resolve, reject) => uploads.set(image.key, { resolve, reject }))
  return { id: crypto.randomUUID().replaceAll('-', ''), name: image.name, preview: image.preview, ready }
}

/** How far a finger drags the transcript down before the keyboard goes, past a tap's jitter. */
const DISMISS_DRAG = 12

/**
 * A chat's composer in the iPhone app. The box itself is native, under the thread (the app's own field rides the keyboard); this keeps
 * the session's side of it: it tells the app what the box offers (Stop, the queue, the model menu), keeps the chat's draft in
 * step with the native field both ways, and sends through the chat's own logic (`onSend`, `onQueue`: replies, `/btw`, steering).
 * What sat on top of the box stays here, at the bottom of the thread: the queued messages and the reply being written.
 */
export function PhoneComposer({
  dorkId,
  transcript,
  placeholder,
  disabled,
  provider,
  picker,
  reply,
  onClearReply,
  queued,
  onSend,
  onQueue,
  onStop,
}: {
  dorkId: string
  /** The transcript's scroller: dragging it down puts the native keyboard away. */
  transcript: RefObject<HTMLElement | null>
  placeholder: string
  disabled: boolean
  provider: string
  picker?: ModelPicker
  reply?: Reply
  onClearReply: () => void
  queued?: ReactNode
  onSend: Send
  onQueue?: Send
  onStop?: () => void
}) {
  const root = useRef<HTMLDivElement>(null)
  const visible = useShown(root)
  useDraftSync(dorkId, { onSend, onQueue, onStop, picker })

  const state: ThreadComposerState = {
    session: dorkId,
    visible,
    disabled,
    placeholder,
    busy: !!onQueue,
    stop: !!onStop,
    sendEmpty: !!reply?.note?.trim(),
    model: picker && { provider, choices: picker.choices, model: picker.model, effort: picker.effort, active: picker.active },
  }
  const json = JSON.stringify(state)
  useEffect(() => postToHost({ kind: 'composer', state: JSON.parse(json) as ThreadComposerState }), [json])
  useEffect(() => () => postToHost({ kind: 'composer', state: null }), [])
  // A reply attached from the transcript puts the cursor in the field, ready to answer it.
  useEffect(() => {
    if (reply) postToHost({ kind: 'focusComposer' })
  }, [reply])
  useDragToDismiss(transcript)
  useChipsFlag(!!queued || !!reply)

  return (
    <div ref={root} data-phone-composer className="mx-auto flex w-full max-w-4xl shrink-0 flex-col gap-2 px-4 pb-2 empty:pb-0">
      {queued && <div className="flex flex-col rounded-[17px] border border-border bg-muted dark:bg-card">{queued}</div>}
      {reply && <ReplyBanner reply={reply} onClear={onClearReply} />}
    </div>
  )
}

/**
 * The chat's draft (`lib/draft`) and the native field, kept equal. The field's edits come in as `draft`; whatever else writes the
 * draft (Chat details' "Ask for…", a queued message taken back, a refused message put back) goes out to the field. A send carries
 * its text, which becomes the draft the chat's send reads, so the field and the draft agree on what went.
 */
function useDraftSync(dorkId: string, handlers: { onSend: Send; onQueue?: Send; onStop?: () => void; picker?: ModelPicker }) {
  const [text] = useDraft(dorkId)
  // What the native field holds, as far as the thread knows; undefined until the chat's draft has gone to it once.
  const field = useRef<string>(undefined)
  const syncField = (next: string) => {
    if (field.current === next) return
    const initial = field.current === undefined
    field.current = next
    postToHost({ kind: 'draft', session: dorkId, text: next, initial })
  }
  useEffect(() => syncField(text))
  const receive = useEffectEvent(async (message: ComposerMessage) => {
    switch (message.kind) {
      case 'draft':
        field.current = message.text
        setDraft(dorkId, message.text)
        break
      case 'send': {
        field.current = message.text
        setDraft(dorkId, message.text)
        const send = (message.queue && handlers.onQueue) || handlers.onSend
        const ok = await send(message.images.map(attached)).catch(() => false)
        // Not sent (another send still running, a refusal): the field gets the draft back.
        if (!ok) syncField(getDraft(dorkId))
        postToHost({ kind: 'sent', id: message.id, ok })
        break
      }
      case 'stop':
        handlers.onStop?.()
        break
      case 'model': {
        const { picker } = handlers
        if (!picker) break
        // Fast mode stays on only where the new model offers it.
        const next = picker.choices.find((c) => c.model === (message.model || 'default'))
        picker.onChange(message.model || undefined, message.effort, !!picker.fast && !!next?.fast)
        break
      }
    }
  })
  useEffect(() => {
    const listener = (event: Event) => void receive((event as CustomEvent<ComposerMessage>).detail)
    events.addEventListener('composer', listener)
    return () => events.removeEventListener('composer', listener)
  }, [])
}

/** The composers showing chips (the queue, a reply) over the native box. */
const withChips = new Set<object>()

/**
 * Marks the document while chips show, for the transcripts' bottom room (styles.css, data-phone-chips). The flag is set from here
 * rather than read with `:has()` on the root, which would restyle the whole document whenever any node is added to it.
 */
function useChipsFlag(chips: boolean) {
  useEffect(() => {
    if (!chips) return
    const token = {}
    withChips.add(token)
    document.documentElement.setAttribute('data-phone-chips', '')
    return () => {
      withChips.delete(token)
      if (!withChips.size) document.documentElement.removeAttribute('data-phone-chips')
    }
  }, [chips])
}

/** Whether the element is drawn: Chat details' other tabs hide the chat's (and so this) with `display: none`. */
function useShown(ref: RefObject<HTMLElement | null>) {
  const [shown, setShown] = useState(true)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const observer = new ResizeObserver(() => setShown(el.getClientRects().length > 0))
    observer.observe(el)
    return () => observer.disconnect()
  }, [ref])
  return shown
}

/** A finger dragging the transcript down puts the native keyboard away, once per touch, as a native list's interactive dismissal does. */
function useDragToDismiss(transcript: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = transcript.current
    if (!el) return
    let from: number | undefined
    const start = (e: TouchEvent) => {
      from = e.touches.length === 1 ? e.touches[0].clientY : undefined
    }
    const move = (e: TouchEvent) => {
      if (from === undefined || e.touches[0].clientY - from < DISMISS_DRAG) return
      from = undefined
      postToHost({ kind: 'dismissKeyboard' })
    }
    el.addEventListener('touchstart', start, { passive: true })
    el.addEventListener('touchmove', move, { passive: true })
    return () => {
      el.removeEventListener('touchstart', start)
      el.removeEventListener('touchmove', move)
    }
  }, [transcript])
}

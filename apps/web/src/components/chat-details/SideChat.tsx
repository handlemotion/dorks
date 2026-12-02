import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { errorMessage, useDorksClient } from '@dorks/client/react'
import type { Block, SideChatSummary, SideChatView } from '@dorks/shared'
import { Button } from '@dorks/ui/button'
import { MessageScroller, MessageScrollerContent, MessageScrollerProvider, MessageScrollerViewport } from '@dorks/ui/message-scroller'
import { useDraft } from '../../lib/draft'
import { usePending } from '../../lib/pending'
import { ChatMessages } from '../ChatBlock'
import { Composer } from '../ChatComposer'
import { EmptyState } from '../EmptyState'

export type SideChatParent = { id: string; awake: boolean; idle: boolean; canWake: boolean }

export function useSideChats(parent?: SideChatParent) {
  const { actions } = useDorksClient()
  const [chats, setChats] = useState<SideChatSummary[]>()
  const id = parent?.id
  const awake = parent?.awake
  useEffect(() => {
    setChats(undefined)
    if (!id || !awake) return
    let cancelled = false
    void actions.sideChats(id).then(
      (list) => {
        if (!cancelled) setChats(list)
      },
      () => undefined, // The runtime or this sandbox's bridge predates side chats.
    )
    return () => {
      cancelled = true
    }
  }, [actions, id, awake])
  const remember = useCallback((chat: SideChatSummary) => {
    setChats((list) => (list?.some((item) => item.id === chat.id) ? list : [chat, ...(list ?? [])]))
  }, [])
  return { chats, remember }
}

export function SideChat({ parent, chatId, draft, onSaved }: { parent: SideChatParent; chatId: string; draft: boolean; onSaved: (chat: SideChatSummary) => void }) {
  const { actions } = useDorksClient()
  const { id, awake, idle, canWake } = parent
  const { chat, setChat, readError, reload } = useSideChatView(id, chatId, awake && !draft)
  const [text, setText] = useDraft(`side-chat:${id}:${chatId}`)
  const send = usePending()
  const stop = usePending()
  const wake = usePending()
  const request = useRef<{ id: string; text: string }>(null)
  const running = Boolean(chat?.running && awake)
  const submit = () =>
    send.run(async () => {
      const current = request.current?.text === text ? request.current : { id: crypto.randomUUID(), text }
      request.current = current
      const next = await actions.sendSideChat(id, chatId, current.id, current.text)
      request.current = null
      setChat(next)
      setText('')
      onSaved(next)
    })

  const wakeButton = canWake && (
    <Button size="sm" variant="outline" disabled={wake.pending} onClick={() => void wake.run(() => actions.wake(id))}>
      Wake sandbox
    </Button>
  )
  return (
    <>
      <SideChatHistory chat={chat} draft={draft} awake={awake} error={readError} onRetry={reload} wakeButton={wakeButton} />
      <Composer
        discussion
        text={text}
        setText={setText}
        placeholder={draft && !idle ? 'Wait for the main chat to finish' : 'Message side chat'}
        focusKey={chatId}
        pending={send.pending || stop.pending}
        disabled={!awake || (draft ? !idle : !chat) || running}
        error={firstError(send.error, stop.error, wake.error, chat?.error)}
        status={
          running && (
            <p className="text-sm text-muted-foreground" role="status">
              Replying…
            </p>
          )
        }
        onSubmit={submit}
        onStop={
          running
            ? () =>
                void stop.run(async () => {
                  await actions.stopSideChat(id, chatId)
                  reload()
                })
            : undefined
        }
      />
    </>
  )
}

function firstError(...errors: (string | undefined)[]) {
  return errors.find(Boolean) ?? ''
}

function useSideChatView(id: string, chatId: string, enabled: boolean) {
  const { actions } = useDorksClient()
  const [chat, setChat] = useState<SideChatView>()
  const [readError, setReadError] = useState('')
  const [retry, setRetry] = useState(0)
  const running = chat?.running
  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = async () => {
      try {
        const next = await actions.sideChat(id, chatId)
        if (cancelled) return
        setReadError('')
        setChat(next)
        if (next.running) timer = setTimeout(() => void read(), 1500)
      } catch (error) {
        if (cancelled) return
        setReadError(errorMessage(error))
        if (running) timer = setTimeout(() => void read(), 4000)
      }
    }
    if (running) timer = setTimeout(() => void read(), 1500)
    else void read()
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [actions, id, chatId, enabled, running, retry])
  return { chat, setChat, readError, reload: () => setRetry((n) => n + 1) }
}

function SideChatHistory({ chat, draft, awake, error, onRetry, wakeButton }: { chat?: SideChatView; draft: boolean; awake: boolean; error: string; onRetry: () => void; wakeButton: ReactNode }) {
  if (!awake)
    return (
      <EmptyState figure="query" title="Sandbox asleep">
        {wakeButton}
      </EmptyState>
    )
  if (draft) return <EmptyState figure="query" title="Start a side chat" description="Ask a follow-up that starts with the main chat’s context." />
  if (error && !chat)
    return (
      <EmptyState figure="query" title="Side chat unavailable" description={error}>
        <Button size="sm" variant="outline" onClick={onRetry}>
          Retry
        </Button>
      </EmptyState>
    )
  const blocks: Block[] = (chat?.messages ?? []).map((message) =>
    message.role === 'user'
      ? { kind: 'user', id: message.id, text: message.text }
      : { kind: 'assistant', id: message.id, text: message.text, streaming: !!chat?.running && message === chat.messages.at(-1) },
  )
  return (
    <MessageScrollerProvider autoScroll defaultScrollPosition="end">
      <MessageScroller>
        <MessageScrollerViewport aria-label="Side chat">
          <MessageScrollerContent className="w-full gap-6 px-6 pt-18 pb-8">
            <ChatMessages blocks={blocks} />
            {error && (
              <p role="status" className="text-sm text-muted-foreground">
                {error}
              </p>
            )}
          </MessageScrollerContent>
        </MessageScrollerViewport>
      </MessageScroller>
    </MessageScrollerProvider>
  )
}

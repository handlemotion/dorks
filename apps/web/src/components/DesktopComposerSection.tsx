import { useMemo, type ComponentProps, type ReactNode } from 'react'
import type { Dork } from '@dorks/client'
import { useDorksClient, useSettings } from '@dorks/client/react'
import { useNavigate } from '@tanstack/react-router'
import { toast } from 'sonner'
import type { AttachedImage } from '../lib/composerTypes'
import { useDraft } from '../lib/draft'
import { rememberModel } from '../lib/lastModel'
import type { MentionTarget } from '../lib/mentionTokens'
import { usePending } from '../lib/pending'
import type { Reply } from '../lib/reply'
import { composerPlaceholder, type ScreenChrome } from '../lib/screenKind'
import { forwardTo } from '../lib/sendRouting'
import { Composer, restoreAttachments, type SecondarySend } from './ChatComposer'
import { useMentions } from './ComposerMenu'
import { useModelSwitch } from './dorkModel'
import { ComposerSlot } from './FloatingComposer'
import { claudePicker, type DorkView } from './SessionChat'

export { restoreAttachments }

type SendWith = (deliver: (message: string) => Promise<unknown>) => (images: AttachedImage[]) => Promise<boolean>

const SIDE_CHAT_COMMAND = { name: 'btw', description: 'Ask a side question in a side chat' }
const modeOf = (dork: DorkView) => dork.mode ?? 'code'
const chatsBuild = (dork: Dork) => (dork.location === 'local' ? undefined : (dork.buildId ?? null))
const composerKind = (composer: ScreenChrome['composer']) => (composer === 'message' ? undefined : 'open')

function useSendTo(dork: DorkView, canReply: boolean, sendWith: SendWith): ((target: MentionTarget) => SecondarySend['onSend']) | undefined {
  const { actions } = useDorksClient()
  const navigate = useNavigate()
  if (!canReply) return undefined
  return (target) =>
    sendWith(async (message) => {
      await actions.sendMessage(target.id, forwardTo(message, dork))
      toast.success(`Sent to ${target.title}`, { action: { label: 'Open', onClick: () => void navigate({ to: '/dorks', search: { dork: target.id } }) } })
    })
}

function DraftComposer({ draftKey, ...props }: Omit<ComponentProps<typeof Composer>, 'text' | 'setText'> & { draftKey: string }) {
  const [text, setText] = useDraft(draftKey)
  return <Composer {...props} draftKey={draftKey} text={text} setText={setText} />
}

function useSessionControls(dork: DorkView, canReply: boolean) {
  const { actions } = useDorksClient()
  const settings = useSettings()
  const stop = usePending()
  const modelSwitch = usePending()
  const picker = claudePicker(
    dork,
    settings?.claudeModels,
    (model, effort, fast) =>
      void modelSwitch.run(async () => {
        await actions.chooseModel(dork.id, model ?? null, effort ?? null, fast)
        if (model && dork.provider !== 'opencode') rememberModel({ provider: dork.provider ?? 'claude', model, effort, fast })
      }),
  )
  const onStop = dork.state === 'working' && !stop.pending && canReply ? () => void stop.run(() => actions.interrupt(dork.id)) : undefined
  const switching = useModelSwitch(dork)
  return { picker, onStop, switching }
}

/**
 * Desktop-only composer wrapper: isolates useMentions (skills/dorks/builds/github-repos), useSendTo, useSettings,
 * and ChatComposer so the phone bundle never parses or executes them.
 */
export function DesktopComposerSection({
  dork,
  chrome,
  messages,
  compact,
  canReply,
  pending,
  reply,
  setReply,
  queueing,
  sendWith,
  sendNow,
  onSendSideChat,
}: {
  dork: DorkView
  chrome: ScreenChrome
  messages: boolean
  compact?: boolean
  canReply: boolean
  pending: boolean
  reply: Reply | undefined
  setReply: (reply: Reply | undefined) => void
  queueing: { placeholder?: string; onQueue?: (images: AttachedImage[]) => Promise<boolean>; queued?: ReactNode }
  sendWith: SendWith
  sendNow: (images: AttachedImage[]) => Promise<boolean> | undefined
  onSendSideChat?: (text: string) => Promise<void>
}) {
  const dorkId = dork.id
  const { actions } = useDorksClient()
  const agentMentions = useMentions(dork.provider, dorkId, dork.commands, chatsBuild(dork))
  const mentions = useMemo(
    () =>
      dork.provider !== 'devin' && onSendSideChat && agentMentions.commands
        ? { ...agentMentions, commands: [SIDE_CHAT_COMMAND, ...agentMentions.commands.filter((c) => c.name !== 'btw')] }
        : agentMentions,
    [agentMentions, dork.provider, onSendSideChat],
  )
  const sendTo = useSendTo(dork, canReply, sendWith)
  const { picker, onStop, switching } = useSessionControls(dork, canReply)
  return (
    <ComposerSlot floating={messages}>
      <DraftComposer
        kind={composerKind(chrome.composer)}
        bare={chrome.composer === 'message'}
        tight={compact}
        repo={dork.repo}
        locationKind={dork.location}
        local={dork.location === 'local'}
        mode={{ value: modeOf(dork) }}
        placeholder={composerPlaceholder(chrome, dork.title, queueing.placeholder)}
        provider={dork.provider ?? 'claude'}
        pending={pending}
        disabled={dork.archived}
        agentLabel={dork.codexModel?.model}
        picker={picker}
        {...switching}
        upload={actions.uploadImage}
        draftKey={dorkId}
        focusKey={compact ? undefined : dorkId}
        typeToFocus={!compact}
        sendTo={sendTo}
        mentions={mentions}
        reply={reply}
        onClearReply={() => setReply(undefined)}
        onSubmit={sendNow}
        sendsWhileUploading
        onQueue={queueing.onQueue}
        queued={queueing.queued}
        onStop={onStop}
      />
    </ComposerSlot>
  )
}

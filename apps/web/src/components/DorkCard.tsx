import { createContext, useContext, useMemo, useState } from 'react'
import { CheckIcon, ExternalLinkIcon } from '@dorks/ui/icons'
import { cardChoice, parseCard, type Block } from '@dorks/shared'
import { Button } from '@dorks/ui/button'
import { usePending } from '../lib/pending'

// A dork card (`card_show`, packages/shared/src/cards.ts): the dork's title and one or two sentences, then its one to three buttons.
// The card is drawn from the tool call, so nothing is stored for it: a tap sends the button's reply as an ordinary message, and the card
// reads the action taken back from the owner's next message. Any next message closes it; a link button opens its page and closes nothing.

/** Sends a tapped action's reply as the owner's message; without it (the owner cannot write here) the buttons are disabled. */
export const SendCardReply = createContext<((text: string) => Promise<unknown>) | undefined>(undefined)

/** The text of the owner's first message after the turn that showed the card, when there is one. */
export const CardNextMessage = createContext<string | undefined>(undefined)

type ToolBlock = Extract<Block, { kind: 'tool' }>

export function DorkCard({ block }: { block: ToolBlock }) {
  const card = useMemo(() => parseCard(block.input), [block.input])
  const send = useContext(SendCardReply)
  const next = useContext(CardNextMessage)
  const { run, pending } = usePending()
  // The tap shows at once; the sent message, when it lands, says the same.
  const [tapped, setTapped] = useState<number>()
  if (!card) return null
  const chosen = cardChoice(card, next) ?? tapped
  const closed = next !== undefined || tapped !== undefined
  const tap = (i: number, reply: string) =>
    send &&
    void run(async () => {
      setTapped(i)
      try {
        await send(reply)
      } catch (e) {
        setTapped(undefined)
        throw e
      }
    })
  return (
    <div
      role="group"
      aria-label={card.title}
      data-testid="dork-card"
      data-status={closed ? 'closed' : 'open'}
      className="flex w-80 max-w-[80%] min-w-0 flex-col rounded-[12px] border border-border bg-background px-3.5 pt-2.5 pb-3"
    >
      <p data-selectable className="text-sm font-medium wrap-anywhere">
        {card.title}
      </p>
      <p data-selectable className="text-sm wrap-anywhere text-muted-foreground">
        {card.text}
      </p>
      <div className="mt-2.5 flex flex-wrap gap-1.5">
        {card.actions.map((action, i) => {
          if ('url' in action)
            return (
              <Button key={action.label} size="sm" variant="ghost" nativeButton={false} render={<a href={action.url} target="_blank" rel="noreferrer" />} className="max-w-full">
                <span className="min-w-0 truncate">{action.label}</span>
                <ExternalLinkIcon aria-hidden />
              </Button>
            )
          const picked = chosen === i
          return (
            <Button
              key={action.label}
              size="sm"
              variant={picked ? 'secondary' : i === 0 && !closed ? 'default' : 'ghost'}
              aria-pressed={closed ? picked : undefined}
              disabled={!send || pending || closed}
              title={action.reply === action.label ? undefined : `Sends "${action.reply}"`}
              onClick={() => tap(i, action.reply)}
              className={`max-w-full ${picked ? 'disabled:opacity-100' : ''}`}
            >
              {picked && <CheckIcon aria-hidden />}
              {/* A label is one word of up to 40 letters at worst: it ends in an ellipsis, so the button stays inside the card. */}
              <span className="min-w-0 truncate">{action.label}</span>
            </Button>
          )
        })}
      </div>
    </div>
  )
}

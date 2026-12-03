import { createContext, useContext, useId, useRef, useState } from 'react'
import { CheckIcon, ChevronLeftIcon, ChevronRightIcon, MessageSquareIcon } from 'lucide-react'
import { type Block, type QuestionSubmission } from '@dorks/shared'
import { Button } from '@dorks/ui/button'
import { Kbd } from '@dorks/ui/kbd'
import { Trace, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceIcon, TraceLine, TraceTitle } from '@dorks/ui/trace'
import { usePending } from '../lib/pending'
import { CARD_BLEED } from './ShipCard'

export const SendQuestionReply = createContext<((response: QuestionSubmission) => Promise<void>) | undefined>(undefined)

type QuestionBlock = Extract<Block, { kind: 'question' }>

export function QuestionCard({ block }: { block: QuestionBlock }) {
  if (block.status === 'pending') return <QuestionForm block={block} />
  const line = (
    <TraceLine>
      <TraceIcon>
        <MessageSquareIcon aria-hidden />
      </TraceIcon>
      <TraceTitle>{block.status === 'answered' ? 'Questions answered' : block.status === 'replied' ? 'Replied in chat' : 'Questions skipped'}</TraceTitle>
    </TraceLine>
  )
  return (
    <Trace data-testid="hook" data-status={block.status} className="my-1.5">
      {block.response ? (
        <TraceCollapsible>
          <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
          <TraceCollapsibleContent className="text-sm whitespace-pre-wrap">{block.response}</TraceCollapsibleContent>
        </TraceCollapsible>
      ) : (
        <div role="status">{line}</div>
      )}
    </Trace>
  )
}

function QuestionForm({ block }: { block: QuestionBlock }) {
  const send = useContext(SendQuestionReply)
  const { run, pending, error } = usePending()
  const [submitted, setSubmitted] = useState(false)
  const [index, setIndex] = useState(0)
  const [answers, setAnswers] = useState<string[][]>([])
  const titleId = useId()
  const title = useRef<HTMLParagraphElement>(null)
  const { questions } = block
  const current = questions[index]
  const last = index === questions.length - 1
  const hasAnswer = Boolean(answers[index]?.length)
  const disabled = !send || pending || submitted
  const select = (label: string) =>
    setAnswers((previous) => {
      const updated = [...previous]
      const selected = previous[index] ?? []
      updated[index] = current.multiSelect ? (selected.includes(label) ? selected.filter((item) => item !== label) : [...selected, label]) : [label]
      return updated
    })

  const go = (next: number) => {
    setIndex(next)
    requestAnimationFrame(() => title.current?.focus())
  }

  const advance = (skip: boolean) => {
    if (disabled || (!skip && !hasAnswer)) return
    if (!last) {
      if (skip) setAnswers((previous) => previous.map((selected, i) => (i === index ? [] : selected)))
      go(index + 1)
      return
    }
    const replies = questions.map((_, i) => (skip && i === index ? [] : (answers[i] ?? [])))
    void run(async () => {
      await send({ id: block.id, questions, answers: replies })
      setSubmitted(true)
    })
  }

  return (
    <form
      aria-label="Questions"
      data-testid="question-card"
      data-status="pending"
      className={`${CARD_BLEED} my-1.5 flex min-w-0 flex-col gap-0.5 rounded-(--control-radius) border border-surface-line bg-surface pt-2.5 pb-3`}
      onSubmit={(event) => {
        event.preventDefault()
        advance(false)
      }}
      onKeyDown={(event) => {
        if (disabled || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
        const option = Number(event.key) - 1
        if (!Number.isInteger(option) || !current.options?.[option]) return
        event.preventDefault()
        select(current.options[option].label)
      }}
    >
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>Questions</span>
        {questions.length > 1 && (
          <div className="flex items-center">
            <Button type="button" size="icon-xs" variant="ghost" aria-label="Previous question" disabled={pending || submitted || index === 0} onClick={() => go(index - 1)}>
              <ChevronLeftIcon aria-hidden />
            </Button>
            <span className="sr-only">
              Question {index + 1} of {questions.length}. {answers.filter((selected) => selected.length).length} answered.
            </span>
            <span aria-hidden className="flex items-center">
              {questions.map((_, i) => (
                <span key={i} className="grid size-6 place-items-center">
                  <span
                    data-current={i === index}
                    data-answered={Boolean(answers[i]?.length)}
                    className="size-1.5 rounded-full border border-muted-foreground data-[answered=true]:border-primary data-[answered=true]:bg-primary data-[current=true]:outline data-[current=true]:outline-offset-2 data-[current=true]:outline-muted-foreground"
                  />
                </span>
              ))}
            </span>
            <Button type="button" size="icon-xs" variant="ghost" aria-label="Next question" disabled={pending || submitted || last} onClick={() => go(index + 1)}>
              <ChevronRightIcon aria-hidden />
            </Button>
          </div>
        )}
      </div>
      <p id={titleId} ref={title} tabIndex={-1} data-selectable className="text-sm font-medium wrap-anywhere outline-none">
        {current.question}
      </p>
      {current.multiSelect && current.options && <p className="text-xs text-muted-foreground">Select all that apply.</p>}
      <div role="group" aria-labelledby={titleId} className="mt-3 flex min-w-0 flex-col gap-1">
        {current.options?.map((option, i) => {
          const selected = answers[index]?.includes(option.label) ?? false
          return (
            <Button
              key={option.label}
              type="button"
              size="sm"
              variant={selected ? 'secondary' : 'ghost'}
              aria-pressed={selected}
              aria-keyshortcuts={String(i + 1)}
              disabled={disabled}
              onClick={() => select(option.label)}
              className="h-auto min-h-8 justify-start gap-4 py-1.5 text-left whitespace-normal"
            >
              <span aria-hidden className="grid size-5 shrink-0 place-items-center">
                <Kbd
                  data-selected={selected}
                  className="grid size-5 min-w-0 place-items-center p-0 text-center tabular-nums data-[selected=true]:size-4 data-[selected=true]:bg-primary data-[selected=true]:text-primary-foreground dark:data-[selected=true]:bg-primary"
                >
                  {selected ? <CheckIcon className="size-3" /> : i + 1}
                </Kbd>
              </span>
              <span className="min-w-0 flex-1 wrap-anywhere">
                {option.label}
                {option.description && <span className="block text-xs font-normal text-muted-foreground">{option.description}</span>}
              </span>
            </Button>
          )
        })}
        {!current.options && <p className="text-sm text-muted-foreground">Reply in chat.</p>}
      </div>
      {send && (
        <div className="mt-1.5 flex flex-wrap justify-end gap-2">
          <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={() => advance(true)}>
            Skip
          </Button>
          {current.options && (
            <Button type="submit" size="sm" disabled={disabled || !hasAnswer}>
              {last && (questions.length > 1 || current.multiSelect) ? 'Send answers' : 'Continue'}
            </Button>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </form>
  )
}

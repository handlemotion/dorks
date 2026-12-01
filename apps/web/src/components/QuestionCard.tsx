import { createContext, useContext, useId, useRef, useState } from 'react'
import { ChevronLeftIcon, ChevronRightIcon, MessageSquareIcon } from 'lucide-react'
import { MAX_QUESTION_ANSWER, questionReply, type Block, type Question } from '@dorks/shared'
import { Button } from '@dorks/ui/button'
import { Kbd } from '@dorks/ui/kbd'
import { Textarea } from '@dorks/ui/textarea'
import { Trace, TraceIcon, TraceLine, TraceTitle } from '@dorks/ui/trace'
import { usePending } from '../lib/pending'
import { CARD_BLEED } from './ShipCard'

export const SendQuestionReply = createContext<((message: string) => Promise<void>) | undefined>(undefined)

type QuestionBlock = Extract<Block, { kind: 'question' }>
type Answer = { option: number } | { text: string }
const answerText = (question: Question, answer?: Answer) => answer && ('option' in answer ? question.options?.[answer.option]?.label : answer.text.trim())

export function QuestionCard({ block }: { block: QuestionBlock }) {
  if (block.status === 'pending') return <QuestionForm block={block} />
  return (
    <Trace data-testid="question-card" data-status={block.status} className="my-1.5">
      <TraceLine role="status" title={block.questions.map((q) => q.question).join('\n')}>
        <TraceIcon>
          <MessageSquareIcon aria-hidden />
        </TraceIcon>
        <TraceTitle>{block.status === 'answered' ? 'Questions answered' : 'Questions skipped'}</TraceTitle>
      </TraceLine>
    </Trace>
  )
}

function QuestionForm({ block }: { block: QuestionBlock }) {
  const send = useContext(SendQuestionReply)
  const { run, pending, error } = usePending()
  const [submitted, setSubmitted] = useState(false)
  const [index, setIndex] = useState(0)
  const [furthest, setFurthest] = useState(0)
  const [answers, setAnswers] = useState<(Answer | undefined)[]>([])
  const titleId = useId()
  const title = useRef<HTMLParagraphElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const { questions } = block
  const current = questions[index]
  const last = index === questions.length - 1
  const answer = answers[index]
  const disabled = !send || pending || submitted
  const custom = answer && 'text' in answer
  const save = (next: Answer | undefined) =>
    setAnswers((previous) => {
      const updated = [...previous]
      updated[index] = next
      return updated
    })

  const go = (next: number) => {
    setIndex(next)
    setFurthest((seen) => Math.max(seen, next))
    requestAnimationFrame(() => title.current?.focus())
  }

  const advance = (skip: boolean) => {
    if (disabled || (!skip && !answerText(current, answer))) return
    if (!last) {
      if (skip) save(undefined)
      go(index + 1)
      return
    }
    const replies = questions.map((question, i) => (skip && i === index ? undefined : answerText(question, answers[i])))
    void run(async () => {
      await send(questionReply(block.id, questions, replies))
      setSubmitted(true)
    })
  }

  return (
    <form
      aria-label="Questions"
      data-testid="question-card"
      data-status="pending"
      className={`${CARD_BLEED} my-1.5 flex min-w-0 flex-col gap-2 rounded-(--control-radius) border border-surface-line bg-surface pt-2.5 pb-3`}
      onSubmit={(event) => {
        event.preventDefault()
        advance(false)
      }}
      onKeyDown={(event) => {
        if (disabled || event.target instanceof HTMLTextAreaElement || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
        const option = Number(event.key) - 1
        if (!Number.isInteger(option) || !current.options?.[option]) return
        event.preventDefault()
        save({ option })
      }}
    >
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>Questions</span>
        {questions.length > 1 && (
          <div className="flex items-center gap-1">
            <Button type="button" size="icon-xs" variant="ghost" aria-label="Previous question" disabled={pending || submitted || index === 0} onClick={() => go(index - 1)}>
              <ChevronLeftIcon aria-hidden />
            </Button>
            <span className="tabular-nums" aria-label={`Question ${index + 1} of ${questions.length}`}>
              {index + 1}/{questions.length}
            </span>
            <Button type="button" size="icon-xs" variant="ghost" aria-label="Next question" disabled={pending || submitted || index === furthest} onClick={() => go(index + 1)}>
              <ChevronRightIcon aria-hidden />
            </Button>
          </div>
        )}
      </div>
      <p id={titleId} ref={title} tabIndex={-1} data-selectable className="text-sm font-medium wrap-anywhere outline-none">
        {current.question}
      </p>
      <div role="group" aria-labelledby={titleId} className="flex min-w-0 flex-col gap-1">
        {current.options?.map((option, i) => {
          const selected = answer && 'option' in answer && answer.option === i
          return (
            <Button
              key={option.label}
              type="button"
              size="sm"
              variant={selected ? 'secondary' : 'ghost'}
              aria-pressed={Boolean(selected)}
              aria-keyshortcuts={String(i + 1)}
              disabled={disabled}
              onClick={() => save({ option: i })}
              className="h-auto min-h-8 justify-start gap-2.5 py-1.5 text-left whitespace-normal"
            >
              <Kbd aria-hidden>{i + 1}</Kbd>
              <span className="min-w-0 wrap-anywhere">
                {option.label}
                {option.description && <span className="block text-xs font-normal text-muted-foreground">{option.description}</span>}
              </span>
            </Button>
          )
        })}
        {!current.options || custom ? (
          <Textarea
            ref={field}
            name="answer"
            autoComplete="off"
            aria-label="Your answer"
            placeholder="Write an answer"
            maxLength={MAX_QUESTION_ANSWER}
            value={custom ? answer.text : ''}
            disabled={disabled}
            onChange={(event) => save({ text: event.target.value })}
          />
        ) : (
          <div>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={disabled}
              onClick={() => {
                save({ text: '' })
                requestAnimationFrame(() => field.current?.focus())
              }}
            >
              Write an answer
            </Button>
          </div>
        )}
      </div>
      {send && (
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={() => advance(true)}>
            Skip
          </Button>
          <Button type="submit" size="sm" disabled={disabled || !answerText(current, answer)}>
            {last && questions.length > 1 ? 'Send answers' : 'Continue'}
          </Button>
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

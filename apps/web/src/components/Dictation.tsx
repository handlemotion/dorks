import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { CheckIcon, LoaderCircleIcon, MicIcon, MicOffIcon, XIcon } from 'lucide-react'
import { DICTATION_PROVIDER_INFO } from '@dorks/shared'
import { Button } from '@dorks/ui/button'
import { Dialog, DialogContent } from '@dorks/ui/dialog'
import { Field, FieldLabel } from '@dorks/ui/field'
import { Input } from '@dorks/ui/input'
import { InputGroupButton } from '@dorks/ui/input-group'
import { ENGINE_LABELS } from '../lib/dictation/engine'
import { DICTATE_KEYS, type Dictation } from '../lib/dictation/useDictation'
import { usePending } from '../lib/pending'
import { KeyHints } from './Keys'
import { SettingsDialogHeader } from './settings/kit/dialog'
import { Tip } from './Tip'

const ROUND = 'size-8 shrink-0 rounded-full!'

/** The mic's tooltip: the shortcut, and under it what the recording runs on (the plan, or the member's own key). */
export function DictateHint({ dictation }: { dictation: Dictation }) {
  const engine = dictation.engine === 'none' ? undefined : ENGINE_LABELS[dictation.engine]
  return (
    <span className="flex flex-col">
      <KeyHints hints={[['Dictate', DICTATE_KEYS]]} />
      {engine && (
        <span data-testid="dictation-engine" className="mx-px mb-[5px] opacity-70">
          {engine}
        </span>
      )}
    </span>
  )
}

/**
 * The composer's mic: starts dictation (or opens the Connect dialog while there is nothing to run it on). Its tooltip carries the
 * shortcut and what it runs on.
 */
export function DictationButton({ dictation, disabled, className }: { dictation: Dictation; disabled?: boolean; className?: string }) {
  if (!dictation.offered) return null
  return (
    <Tip label={<DictateHint dictation={dictation} />}>
      <InputGroupButton
        size="icon-sm"
        variant="ghost"
        data-dictation-trigger
        aria-label="Dictate"
        disabled={disabled}
        onClick={dictation.start}
        className={`${ROUND} text-muted-foreground hover:text-foreground ${className ?? ''}`}
      >
        <MicIcon className="size-4" />
      </InputGroupButton>
    </Tip>
  )
}

/**
 * The composer while it records: a round X on the left cancels (Escape), the live waveform runs between, and a round filled check
 * on the right accepts (Enter). The transcript itself appears in the composer's own field above.
 */
export function DictationBar({ dictation, className }: { dictation: Dictation; className?: string }) {
  const finishing = dictation.phase === 'finishing'
  return (
    <div role="group" aria-label="Dictation" data-testid="dictation-bar" data-phase={dictation.phase} className={`flex w-full items-center gap-3 ${className ?? ''}`}>
      <Tip label={<KeyHints hints={[['Cancel', ['Esc']]]} />}>
        <InputGroupButton
          size="icon-sm"
          variant="ghost"
          aria-label="Cancel dictation"
          onClick={dictation.cancel}
          className={`${ROUND} bg-foreground/[0.06] text-muted-foreground hover:bg-foreground/[0.1] hover:text-foreground`}
        >
          <XIcon className="size-4" />
        </InputGroupButton>
      </Tip>
      <Waveform level={dictation.level} />
      <Tip label={<KeyHints hints={[['Accept', ['Enter']]]} />}>
        <InputGroupButton
          size="icon-sm"
          variant="default"
          aria-label="Accept dictation"
          disabled={finishing}
          onClick={dictation.accept}
          className={`${ROUND} bg-foreground text-background hover:bg-foreground/85 disabled:opacity-100`}
        >
          {finishing ? <LoaderCircleIcon className="size-4 animate-spin" /> : <CheckIcon className="size-4" strokeWidth={2.5} />}
        </InputGroupButton>
      </Tip>
      <span className="sr-only" role="status">
        {dictation.phase === 'starting' ? 'Starting dictation' : finishing ? 'Finishing dictation' : 'Listening'}
      </span>
    </div>
  )
}

/** Why the last recording failed or stopped by itself (a blocked microphone, a lost connection, the ten minutes), until dismissed. */
export function DictationNotice({ dictation, className }: { dictation: Dictation; className?: string }) {
  if (!dictation.notice) return null
  return (
    <p role="alert" data-testid="dictation-notice" className={`flex items-start gap-2 text-[13px] leading-5 text-muted-foreground ${className ?? ''}`}>
      <MicOffIcon aria-hidden className="mt-[3px] size-3.5 shrink-0" />
      <span className="min-w-0 flex-1 text-pretty">{dictation.notice}</span>
      <button type="button" aria-label="Dismiss" onClick={dictation.dismissNotice} className="-m-1 rounded-sm p-1 hover:text-foreground">
        <XIcon className="size-3.5" />
      </button>
    </p>
  )
}

/** The Connect dialog a composer's mic opens while there is nothing to run dictation on. */
export function DictationConnect({ dictation }: { dictation: Dictation }) {
  if (!dictation.saveKey) return null
  return <DictationKeyDialog open={dictation.connecting} onOpenChange={dictation.setConnecting} connected={dictation.connected} included={dictation.engine === 'plan'} saveKey={dictation.saveKey} />
}

/**
 * Settings › Connections' Dictation entry and the composer's Connect dialog: the member's own Google API key. Write-only: the
 * server keeps it encrypted and only ever says whether one is saved. `included`: the workspace's plan includes dictation, so the
 * key is a choice (their own Google account instead of Dorks'), not what turns it on.
 */
export function DictationKeyDialog({
  open,
  onOpenChange,
  connected,
  included,
  saveKey,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  connected: boolean
  included?: boolean
  saveKey: (key: string) => Promise<void>
}) {
  const info = DICTATION_PROVIDER_INFO.google
  const [key, setKey] = useState('')
  const { run, pending } = usePending()
  const save = (value: string) =>
    void run(async () => {
      await saveKey(value)
      setKey('')
      onOpenChange(false)
    })
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <SettingsDialogHeader title="Dictation" description={connected ? ENGINE_LABELS.key : included ? ENGINE_LABELS.plan : 'Say a prompt instead of typing it'} />
        {open && (
          <form
            data-slot="dialog-body"
            data-testid="dictation-connect"
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault()
              if (key.trim()) save(key.trim())
            }}
          >
            <p className="text-sm text-muted-foreground">
              {included
                ? `Dictation is included with your plan and runs on Google's ${info.modelName}. With your own API key it runs on your Google account instead, and usage shows there.`
                : `Dictation runs on Google's ${info.modelName} with your own API key, so usage shows in your Google account.`}{' '}
              Dorks keeps the key encrypted and stores no audio. Create a key in{' '}
              <a href={info.keyUrl} target="_blank" rel="noreferrer" className="text-foreground underline underline-offset-2">
                Google AI Studio
              </a>
              .
            </p>
            <Field>
              <FieldLabel htmlFor="dictation-key">{info.keyLabel}</FieldLabel>
              <Input id="dictation-key" type="password" autoComplete="off" value={key} onChange={(event) => setKey(event.target.value)} />
            </Field>
            <div className="flex justify-end gap-2">
              {connected && (
                <Button type="button" size="sm" variant="destructive" disabled={pending} onClick={() => save('')}>
                  Disconnect
                </Button>
              )}
              <Button type="submit" size="sm" variant="outline" disabled={!key.trim() || pending}>
                {connected ? 'Replace' : 'Connect'}
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  )
}

const REDUCED = '(prefers-reduced-motion: reduce)'
const subscribeReduced = (notify: () => void) => {
  const query = matchMedia(REDUCED)
  query.addEventListener('change', notify)
  return () => query.removeEventListener('change', notify)
}
const useReducedMotion = () =>
  useSyncExternalStore(
    subscribeReduced,
    () => matchMedia(REDUCED).matches,
    () => false,
  )

/** One bar every 5px: a 3px bar and a 2px gap. */
const STEP = 5
const BAR = 3
/** A new bar this often, so the width of a 720px composer is about nine seconds of sound. */
const SAMPLE_MS = 60
/** Under this the moment counts as silence and is drawn as a dot. */
const SILENT = 0.12

/**
 * The live waveform of what the microphone hears, across the width it is given: the newest moment at the right edge, older ones
 * moving left, a bar as tall as the moment was loud and a dot where it was silent (and where nothing has been heard yet). Drawn on
 * a canvas in the text colour, so nothing re-renders while it runs. With reduced motion it is a level meter that stays in place.
 */
export function Waveform({ level }: { level: () => number }) {
  const reduced = useReducedMotion()
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const el = canvas.current
    const ctx = el?.getContext('2d')
    if (reduced || !el || !ctx) return
    const history: number[] = []
    let frame = 0
    let last = 0
    const draw = (now: number) => {
      frame = requestAnimationFrame(draw)
      if (now - last < SAMPLE_MS) return
      last = now
      const { width, height } = el.getBoundingClientRect()
      const ratio = window.devicePixelRatio || 1
      if (el.width !== Math.round(width * ratio) || el.height !== Math.round(height * ratio)) {
        el.width = Math.round(width * ratio)
        el.height = Math.round(height * ratio)
      }
      const bars = Math.max(1, Math.floor(width / STEP))
      history.push(level())
      if (history.length > bars) history.splice(0, history.length - bars)
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
      ctx.clearRect(0, 0, width, height)
      ctx.fillStyle = getComputedStyle(el).color
      const mid = height / 2
      for (let i = 0; i < bars; i++) {
        const value = history[history.length - 1 - i] ?? 0
        const x = width - (i + 1) * STEP + (STEP - BAR) / 2
        if (value < SILENT) {
          ctx.globalAlpha = 0.3
          ctx.beginPath()
          ctx.arc(x + BAR / 2, mid, 1, 0, Math.PI * 2)
          ctx.fill()
          continue
        }
        const tall = Math.max(4, value * (height - 2))
        ctx.globalAlpha = 0.9
        ctx.beginPath()
        ctx.roundRect(x, mid - tall / 2, BAR, tall, BAR / 2)
        ctx.fill()
      }
    }
    frame = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(frame)
  }, [level, reduced])
  if (reduced) return <LevelMeter level={level} />
  return <canvas ref={canvas} aria-hidden data-testid="dictation-waveform" className="h-7 min-w-0 flex-1 text-foreground" />
}

/** Reduced motion's stand-in for the waveform: one track whose fill is how loud it is now, stepped a few times a second, nothing moving across. */
function LevelMeter({ level }: { level: () => number }) {
  const [value, setValue] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => setValue(Math.round(level() * 10) / 10), 250)
    return () => clearInterval(timer)
  }, [level])
  return (
    <div
      role="meter"
      aria-label="Microphone level"
      aria-valuemin={0}
      aria-valuemax={1}
      aria-valuenow={value}
      data-testid="dictation-meter"
      className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-foreground/10"
    >
      <div className="h-full rounded-full bg-foreground/70" style={{ width: `${value * 100}%` }} />
    </div>
  )
}

import { useState, type ReactNode } from 'react'
import { ImageIcon, ListEndIcon, MicIcon, PlusIcon } from 'lucide-react'
import { InputGroupButton } from '@dorks/ui/input-group'
import { Popover, PopoverContent, PopoverTrigger } from '@dorks/ui/popover'
import { MENU_POPUP_CLASS } from '@dorks/ui/dropdown-menu'

export const COMPOSER_PILL = 'rounded-full bg-foreground/[0.06] text-muted-foreground hover:bg-foreground/[0.1] hover:text-foreground [--control-radius:var(--radius-pill)]'

export function PhoneComposerActions({
  locked,
  active,
  onDictation,
  onAttach,
  onQueue,
  repository,
  usage,
  model,
  send,
}: {
  locked: boolean
  active: boolean
  onDictation: () => void
  onAttach?: () => void
  onQueue?: () => void
  repository: ReactNode
  usage: ReactNode
  model: ReactNode
  send: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const run = (action: () => void) => {
    action()
    setOpen(false)
  }
  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={
            <InputGroupButton size="icon-sm" className={`size-7 shrink-0 ${COMPOSER_PILL}`} aria-label="Composer options">
              <PlusIcon className="size-4" />
            </InputGroupButton>
          }
        />
        <PopoverContent align="start" side="top" className={`${MENU_POPUP_CLASS} w-56 gap-0 p-1 ring-0`} aria-label="Composer options">
          <InputGroupButton size="sm" className="h-9 justify-start px-2 text-muted-foreground" disabled={!onAttach} onClick={() => onAttach && run(onAttach)}>
            <ImageIcon className="size-3.5" />
            Attach images
          </InputGroupButton>
          {onQueue && (
            <InputGroupButton size="sm" className="h-9 justify-start px-2 text-muted-foreground" onClick={() => run(onQueue)}>
              <ListEndIcon className="size-3.5" />
              Queue message
            </InputGroupButton>
          )}
          {repository}
          <div className="pl-2 empty:hidden">{usage}</div>
        </PopoverContent>
      </Popover>
      <div className="ml-auto flex min-w-0 items-center gap-1.5">
        {model}
        <InputGroupButton
          size="icon-sm"
          className={`size-7 shrink-0 ${COMPOSER_PILL} aria-pressed:bg-foreground/[0.12] aria-pressed:text-foreground`}
          aria-label={active ? 'Stop dictation' : 'Start dictation'}
          aria-pressed={active}
          disabled={locked}
          onClick={onDictation}
        >
          <MicIcon className="size-4" />
        </InputGroupButton>
        <span className="flex shrink-0">{send}</span>
      </div>
    </>
  )
}

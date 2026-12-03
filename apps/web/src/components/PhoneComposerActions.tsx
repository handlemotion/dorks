import { useState, type ReactNode } from 'react'
import { ImageIcon, ListEndIcon, MicIcon, PlusIcon } from 'lucide-react'
import { InputGroupButton } from '@dorks/ui/input-group'
import { Popover, PopoverContent, PopoverTrigger } from '@dorks/ui/popover'
import { MENU_POPUP_CLASS } from '@dorks/ui/dropdown-menu'

const PILL = 'h-[32px] rounded-full [--control-radius:var(--radius-pill)]'
export const PHONE_COMPOSER_OUTLINE = `${PILL} border-foreground/10 bg-transparent hover:bg-transparent aria-expanded:bg-transparent dark:hover:bg-transparent`
const ATTACH_PILL = `${PILL} w-8 bg-foreground/[0.06] hover:bg-foreground/[0.06] aria-expanded:bg-foreground/[0.06] dark:hover:bg-foreground/[0.06]`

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
      <div className="flex min-w-0 items-center gap-1.5">
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger
            render={
              <InputGroupButton size="icon-sm" className={`shrink-0 ${ATTACH_PILL}`} aria-label="Composer options">
                <PlusIcon className="size-4" strokeWidth={1.5} />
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
        {model}
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        <InputGroupButton
          size="icon-sm"
          className={`w-8 shrink-0 ${PHONE_COMPOSER_OUTLINE} aria-pressed:border-foreground/35 aria-pressed:text-foreground`}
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

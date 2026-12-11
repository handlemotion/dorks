import type { ComponentProps, ReactNode } from 'react'
import { cn } from '@dorks/ui/cn'
import { FieldLabel } from '@dorks/ui/field'
import { Input } from '@dorks/ui/input'
import { Textarea } from '@dorks/ui/textarea'

/**
 * Fields for what is code rather than words: variable names, commands, paths, URLs, scripts. Mono at 12px, in a dialog's stacked
 * fields (`SettingsDialog`) or a page's editor. Pages use these instead of restyling Input and Textarea.
 */
export function SettingsCodeInput({ className, ...props }: ComponentProps<typeof Input>) {
  return <Input spellCheck={false} autoComplete="off" className={cn('font-mono text-xs', className)} {...props} />
}

export function SettingsCodeTextarea({ className, ...props }: ComponentProps<typeof Textarea>) {
  return <Textarea spellCheck={false} className={cn('font-mono text-xs', className)} {...props} />
}

/** A whole script edited in place: the group's full width, borderless, mono. The page saves it from the toast (`useSettingsForm`). */
export function SettingsScriptEditor(props: ComponentProps<typeof Textarea>) {
  return (
    <Textarea
      spellCheck={false}
      rows={8}
      className="max-w-none! min-h-32 rounded-none border-0 bg-transparent px-4 py-3 font-mono text-xs leading-5 md:text-xs focus-visible:ring-0 dark:bg-transparent"
      {...props}
    />
  )
}

/** Words edited in place (notes, in markdown): the group's full width, borderless, in the page's type. Saved from the toast. */
export function SettingsTextEditor(props: ComponentProps<typeof Textarea>) {
  return <Textarea rows={4} className="max-w-none! min-h-24 rounded-none border-0 bg-transparent px-4 py-3 text-sm leading-5 md:text-sm focus-visible:ring-0 dark:bg-transparent" {...props} />
}

/** The label beside a checkbox in a dialog: regular weight, as a sentence rather than a field's name. */
export function SettingsCheckboxLabel({ children, htmlFor }: { children: ReactNode; htmlFor: string }) {
  return (
    <FieldLabel htmlFor={htmlFor} className="font-normal">
      {children}
    </FieldLabel>
  )
}

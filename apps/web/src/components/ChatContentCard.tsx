import type { ReactNode } from 'react'

export const CHAT_CARD_ACTION = 'size-6 rounded-[6px] text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground'

export function ChatContentCard({ label, action, children, className = '' }: { label: ReactNode; action: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={`my-(--card-gap,1rem) overflow-hidden rounded-[10px] border border-border bg-muted dark:bg-card ${className}`}>
      <div className="flex h-8 items-center justify-between gap-2 pr-1.5 pl-3 text-xs text-muted-foreground">
        {label}
        {action}
      </div>
      <div className="-mx-px -mb-px overflow-hidden rounded-[10px] border border-border bg-surface dark:bg-background">{children}</div>
    </div>
  )
}

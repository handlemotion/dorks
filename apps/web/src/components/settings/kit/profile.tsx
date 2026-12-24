import { useEffect, useRef, useState, type ReactNode } from 'react'
import { CameraIcon, ImageUpIcon, Trash2Icon } from '@dorks/ui/icons'
import { cn } from '@dorks/ui/cn'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@dorks/ui/dropdown-menu'
import { PICTURE_ACCEPT, preparePicture } from '../../../lib/picture'
import { usePending } from '../../../lib/pending'
import { StatusDot, type Tone } from '../kit'

/**
 * A user or organization identity row with a prominent profile picture on the left (48px by default, 40px in compact member rows).
 * When `onUpload` is supplied, clicking the big profile picture opens the file picker (or Upload new / Remove menu when a photo is
 * already set) with a subtle hover affordance.
 */
export function SettingsProfileRow({
  name,
  subtitle,
  image,
  shape = 'round',
  size = 'default',
  fallback,
  status,
  statusLabel,
  badge,
  onUpload,
  onRemove,
  uploadLabel = 'photo',
  control,
  className,
}: {
  name: ReactNode
  subtitle?: ReactNode
  image?: string | null
  shape?: 'round' | 'square'
  size?: 'default' | 'compact'
  fallback: ReactNode
  status?: Tone
  statusLabel?: string
  badge?: ReactNode
  onUpload?: (picture: Blob) => Promise<unknown>
  onRemove?: () => Promise<unknown>
  uploadLabel?: string
  control?: ReactNode
  className?: string
}) {
  const input = useRef<HTMLInputElement>(null)
  const { run, pending } = usePending()
  const compact = size === 'compact'
  const rounded = shape === 'round' ? 'rounded-full' : 'rounded-[10px]'

  const avatar = <ProfilePicture image={image ?? null} shape={shape} size={size} fallback={fallback} editable={!!onUpload} pending={pending} />

  const triggerClass = cn(
    'group/avatar relative flex shrink-0 cursor-pointer outline-none transition-[opacity,transform] duration-150 ease-out active:enabled:scale-[0.97] focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:cursor-default disabled:opacity-60',
    rounded,
  )

  const leadGraphic = !onUpload ? (
    avatar
  ) : (
    <>
      <input
        ref={input}
        type="file"
        accept={PICTURE_ACCEPT}
        tabIndex={-1}
        className="sr-only"
        aria-label={`${uploadLabel} file`}
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) void run(async () => onUpload(await preparePicture(file)))
        }}
      />
      {image ? (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger disabled={pending} render={<button type="button" aria-label={`Change ${uploadLabel}`} className={triggerClass} />}>
            {avatar}
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-52">
            <DropdownMenuItem onClick={() => input.current?.click()}>
              <ImageUpIcon />
              Upload new picture
            </DropdownMenuItem>
            {onRemove && (
              <DropdownMenuItem variant="destructive" onClick={() => void run(onRemove)}>
                <Trash2Icon />
                Remove picture
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <button type="button" aria-label={`Upload ${uploadLabel}`} disabled={pending} className={triggerClass} onClick={() => input.current?.click()}>
          {avatar}
        </button>
      )}
    </>
  )

  return (
    <div data-slot="settings-row" className={cn('flex w-full min-w-0 items-center justify-between gap-3', compact ? 'min-h-[60px] px-3 py-2.5' : 'min-h-[72px] px-3.5 py-3', className)}>
      <div className={cn('flex min-w-0 flex-1 items-center', compact ? 'gap-3' : 'gap-3.5')}>
        {leadGraphic}
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex min-w-0 items-center gap-[7px]">
            <span className={cn('min-w-0 truncate font-medium text-foreground', compact ? 'text-[13.5px] leading-snug' : 'text-[15px] leading-snug')}>{name}</span>
            {status && <StatusDot tone={status} title={statusLabel} />}
            {badge && (
              <span className="inline-flex h-[18px] shrink-0 items-center rounded-full bg-black/[0.06] px-1.5 text-[11px] font-normal text-muted-foreground dark:bg-white/[0.09]">{badge}</span>
            )}
          </div>
          {(pending || subtitle) && (
            <span className={cn('min-w-0 truncate font-normal text-muted-foreground', compact ? 'text-[12px] leading-snug' : 'text-[12.5px] leading-snug')}>{pending ? 'Uploading…' : subtitle}</span>
          )}
        </div>
      </div>
      {control && <div className="flex shrink-0 items-center gap-2">{control}</div>}
    </div>
  )
}

function ProfilePicture({
  image,
  shape,
  size,
  fallback,
  editable,
  pending,
}: {
  image: string | null
  shape: 'round' | 'square'
  size: 'default' | 'compact'
  fallback: ReactNode
  editable?: boolean
  pending?: boolean
}) {
  const [broken, setBroken] = useState<string | null>(null)
  useEffect(() => {
    setBroken(null)
  }, [image])
  const px = size === 'compact' ? 40 : 48
  const box = cn(
    'relative grid shrink-0 place-items-center overflow-hidden border border-black/[0.075] bg-black/[0.055] text-foreground select-none dark:border-white/[0.08] dark:bg-white/[0.09]',
    size === 'compact' ? 'size-10 text-[14px] font-medium' : 'size-12 text-[16px] font-medium',
    shape === 'round' ? 'rounded-full' : 'rounded-[10px]',
  )
  const hasImg = Boolean(image && broken !== image)
  return (
    <span aria-hidden className={box}>
      {hasImg ? <img alt="" src={image!} width={px} height={px} draggable={false} className="size-full object-cover" onError={() => setBroken(image)} /> : fallback}
      {editable && (
        <span
          className={cn(
            'pointer-events-none absolute inset-0 flex items-center justify-center bg-black/40 text-white opacity-0 transition-opacity duration-150 group-hover/avatar:opacity-100',
            pending && 'opacity-100',
          )}
        >
          <CameraIcon className="size-4" />
        </span>
      )}
    </span>
  )
}

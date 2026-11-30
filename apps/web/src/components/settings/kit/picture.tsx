import { useRef, useState, type ReactNode } from 'react'
import { ImageUpIcon, Trash2Icon } from 'lucide-react'
import { cn } from '@dorks/ui/cn'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@dorks/ui/dropdown-menu'
import { PICTURE_ACCEPT, preparePicture } from '../../../lib/picture'
import { usePending } from '../../../lib/pending'
import { SettingsRow } from '../kit'

/**
 * A picture, after Transitive's avatar row: the label on the left, the picture on the right as the control. With none set, clicking it
 * picks a file; once one is, it opens Upload new picture / Remove picture. The account's is round, an org's logo a 6px-rounded square;
 * both fall back to an initial on the same light tint. The file is prepared in the browser (lib/picture.ts) and sent to Dorks Cloud
 * through this computer's server. Without `onUpload` it only shows the picture.
 */
export function PictureRow({
  label,
  image,
  shape,
  fallback,
  onUpload,
  onRemove,
}: {
  label: string
  image: string | null
  shape: 'round' | 'square'
  /** What shows without a picture: initials, a glyph. */
  fallback: ReactNode
  onUpload?: (picture: Blob) => Promise<unknown>
  onRemove?: () => Promise<unknown>
}) {
  const input = useRef<HTMLInputElement>(null)
  const { run, pending, error } = usePending()
  const shown = <Picture image={image} shape={shape} fallback={fallback} />
  const button = 'flex cursor-pointer rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/30 disabled:cursor-default disabled:opacity-60'
  return (
    <SettingsRow
      label={label}
      description={
        error ? (
          <span role="alert" className="text-destructive">
            {error}
          </span>
        ) : pending ? (
          'Uploading…'
        ) : undefined
      }
      control={
        !onUpload ? (
          shown
        ) : (
          <>
            <input
              ref={input}
              type="file"
              accept={PICTURE_ACCEPT}
              tabIndex={-1}
              className="sr-only"
              aria-label={`${label} file`}
              onChange={(e) => {
                const file = e.target.files?.[0]
                e.target.value = ''
                if (file) void run(async () => onUpload(await preparePicture(file)))
              }}
            />
            {image ? (
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger disabled={pending} render={<button type="button" aria-label={`Change ${label.toLowerCase()}`} className={button} />}>
                  {shown}
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-52">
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
              <button type="button" aria-label={`Upload ${label.toLowerCase()}`} disabled={pending} className={button} onClick={() => input.current?.click()}>
                {shown}
              </button>
            )}
          </>
        )
      }
    />
  )
}

/** The picture, 30px, or its initial on the light tint every fallback mark uses (OrgMark's too). */
function Picture({ image, shape, fallback }: { image: string | null; shape: 'round' | 'square'; fallback: ReactNode }) {
  const [broken, setBroken] = useState<string | null>(null)
  const box = cn('size-[30px] shrink-0 overflow-hidden', shape === 'round' ? 'rounded-full' : 'rounded-md')
  if (image && broken !== image) return <img alt="" src={image} width={30} height={30} draggable={false} className={cn(box, 'object-cover')} onError={() => setBroken(image)} />
  return (
    <span aria-hidden className={cn(box, 'grid place-items-center bg-foreground/6 text-xs text-muted-foreground')}>
      {fallback}
    </span>
  )
}

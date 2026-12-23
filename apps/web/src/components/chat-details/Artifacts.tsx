import { usePhoneThread } from '../../phone/context'
import { SessionImage } from '../SessionImage'
import { useEffect, useRef, type ReactNode } from 'react'
import { Button } from '@dorks/ui/button'
import { EmptyState } from '../EmptyState'
import { ImageLightbox, ImageTrigger, type LightboxImage } from '../ImageLightbox'
import { port, type PreviewServer } from '../PreviewBrowser'
import { Stat, sum, type FileChange } from '../PullRequestPanel'
import { PanelScroll } from '../TopFade'
import type { Artifact } from './types'

/**
 * A grid of tiles split by full hairlines (each tile draws its right and bottom edge; the grid hides only the outer right one, so the last row keeps its bottom line). The first tile
 * is the code changes, when there are any.
 */
export function Artifacts({
  artifacts,
  changes,
  previews,
  onOpenChanges,
  onOpenPreview,
  onAsk,
}: {
  artifacts: Artifact[]
  changes: FileChange[]
  previews: PreviewServer[]
  onOpenChanges: () => void
  onOpenPreview: (server: PreviewServer) => void
  onAsk?: (text: string) => void
}) {
  const phone = usePhoneThread()
  const scroller = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const root = scroller.current
    if (!root || phone) return
    // Fetch near the panel, so a long gallery does not spend the first connection slots on distant rows.
    const observer = new IntersectionObserver(
      (entries) => {
        for (const { target, isIntersecting } of entries) {
          if (!isIntersecting) continue
          const image = target as HTMLImageElement
          const thumb = image.dataset.artifactThumb
          if (thumb) image.src = thumb
          observer.unobserve(image)
        }
      },
      { root, rootMargin: '480px 0px' },
    )
    for (const image of root.querySelectorAll('img[data-artifact-thumb]:not([src])')) observer.observe(image)
    return () => observer.disconnect()
  }, [artifacts, phone])

  if (artifacts.length === 0 && changes.length === 0 && previews.length === 0)
    return (
      <EmptyState face="asleep" title="No artifacts yet" description="Screenshots, previews and files from this chat appear here.">
        {onAsk && (
          <Button size="sm" variant="outline" onClick={() => onAsk('Take a screenshot of the current UI and add it to the artifacts.')}>
            Ask for a screenshot
          </Button>
        )}
      </EmptyState>
    )
  // The images among the artifacts share one lightbox, so opening one pages through the others.
  const images: LightboxImage[] = []
  const tiles = artifacts.map((a) => {
    const index = a.src ? images.length : undefined
    const thumbnail = a.thumb ?? a.src
    if (a.src) images.push({ id: a.id, src: a.src, thumb: a.thumb, alt: a.name, caption: a.name, width: a.width, height: a.height, imageId: a.imageId })
    return (
      <Tile
        key={a.id}
        image={index}
        href={a.href}
        onClick={a.onOpen}
        thumb={(imageRef) =>
          thumbnail && index !== undefined ? (
            <SessionImage
              ref={imageRef}
              src={phone || index < 3 ? thumbnail : undefined}
              data-artifact-thumb={!phone && index >= 3 ? thumbnail : undefined}
              alt=""
              decoding="async"
              className="size-full object-cover"
            />
          ) : a.onOpen ? (
            <DocThumb />
          ) : null
        }
        label={a.type}
      >
        {a.name}
      </Tile>
    )
  })
  return (
    <PanelScroll ref={scroller} className="flex flex-col pt-(--bar)">
      <ImageLightbox images={images} label="Artifacts">
        {/* shrink-0: clipping would otherwise let it shrink to the panel's height and cut the grid off instead of scrolling it. */}
        <div className="@container shrink-0 overflow-hidden">
          <ul className="-mr-px grid grid-cols-2 @lg:grid-cols-3 @3xl:grid-cols-4">
            {changes.length > 0 && (
              <Tile onClick={onOpenChanges} thumb={() => <DiffThumb />} label={<Stat additions={sum(changes, 'additions')} deletions={sum(changes, 'deletions')} />} meta={`${changes.length} files`}>
                Code changes
              </Tile>
            )}
            {previews.map((server) => (
              <Tile
                key={server.url}
                onClick={() => onOpenPreview(server)}
                thumb={() => <PreviewThumb server={server} />}
                label={
                  <span className="flex items-center gap-1.5">
                    <span aria-hidden className="size-1.5 rounded-full bg-emerald-500" />
                    Running
                  </span>
                }
                meta={server.port ? `:${server.port}` : port(server.url)}
              >
                {server.name}
              </Tile>
            ))}
            {tiles}
          </ul>
        </div>
      </ImageLightbox>
    </PanelScroll>
  )
}

type ImageRef = (node: HTMLImageElement | null) => void

/** A tile: an image opens the artifacts lightbox at `image`, anything else opens `href` or runs `onClick`. */
function Tile({
  thumb,
  label,
  meta,
  image,
  href,
  onClick,
  children,
}: {
  thumb: (imageRef?: ImageRef) => ReactNode
  label: ReactNode
  meta?: string
  image?: number
  href?: string
  onClick?: () => void
  children: string
}) {
  const body = (imageRef?: ImageRef) => (
    <>
      <div className="aspect-[16/10] overflow-hidden rounded-[8px] bg-app outline outline-1 -outline-offset-1 outline-black/10 dark:outline-white/10">{thumb(imageRef)}</div>
      <div className="mt-3.5 flex items-baseline justify-between gap-2 text-xs text-muted-foreground">
        {label}
        {meta && <span className="tabular-nums">{meta}</span>}
      </div>
      <div className="mt-1 truncate text-sm" title={children}>
        {children}
      </div>
    </>
  )
  const cls = 'block w-full px-(--details-text) pt-5 pb-4 text-left transition-colors hover:bg-foreground/[0.03] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring'
  return (
    <li className="border-r border-b">
      {image !== undefined ? (
        <ImageTrigger index={image} className={`${cls} cursor-zoom-in`} aria-label={`Open ${children}`}>
          {/* Only the image morphs into the viewer (morphRef), not the whole tile with its labels. */}
          {({ imageRef, morphRef }) =>
            body((node) => {
              imageRef(node)
              morphRef(node)
            })
          }
        </ImageTrigger>
      ) : onClick ? (
        <button type="button" className={cls} onClick={onClick}>
          {body()}
        </button>
      ) : href ? (
        <a className={cls} href={href} target="_blank" rel="noreferrer">
          {body()}
        </a>
      ) : (
        <div className={cls}>{body()}</div>
      )}
    </li>
  )
}

/**
 * A running preview's thumbnail, drawn like a mini browser window (matching DocThumb and DiffThumb).
 * Mounting a live scaled iframe per tile would spin up a full renderer process and 4x GPU surface for every
 * preview in the grid; clicking the tile opens the real live PreviewBrowser on demand.
 */
function PreviewThumb({ server }: { server: PreviewServer }) {
  const label = server.port ? `:${server.port}` : port(server.url)
  return (
    <div aria-hidden className="flex size-full flex-col bg-background">
      <div className="flex items-center gap-1.5 border-b border-border/60 px-2.5 py-1.5">
        <span className="size-1.5 rounded-full bg-foreground/15" />
        <span className="size-1.5 rounded-full bg-foreground/15" />
        <span className="size-1.5 rounded-full bg-foreground/15" />
        {label && <span className="ml-1 truncate rounded bg-foreground/[0.06] px-1.5 py-0.5 font-mono text-[10px] leading-none text-muted-foreground tabular-nums">{label}</span>}
      </div>
      <div className="flex flex-1 flex-col justify-center gap-2 px-[14%] py-2">
        <div className="h-2 w-2/5 rounded-full bg-foreground/20" />
        <div className="grid grid-cols-3 gap-1.5">
          <div className="col-span-2 h-8 rounded-[4px] bg-foreground/[0.06]" />
          <div className="h-8 rounded-[4px] bg-foreground/[0.06]" />
        </div>
        <div className="h-1.5 w-3/4 rounded-full bg-foreground/10" />
      </div>
    </div>
  )
}

/** A page of text, drawn: a document's thumbnail. */
function DocThumb() {
  const rows = ['w-2/5 h-2 bg-foreground/25', 'w-4/5 bg-foreground/10', 'w-3/4 bg-foreground/10', 'w-5/6 bg-foreground/10', 'w-2/3 bg-foreground/10']
  return (
    <div className="flex size-full flex-col justify-center gap-1.5 bg-background px-[18%]">
      {rows.map((r, i) => (
        <div key={i} className={`h-1.5 rounded-full ${r}`} />
      ))}
    </div>
  )
}

/** A few diff lines, drawn: the code-changes tile's thumbnail. */
function DiffThumb() {
  const rows = ['w-1/2 bg-foreground/10', 'w-3/4 bg-red-500/70', 'w-2/3 bg-emerald-500/70', 'w-4/5 bg-emerald-500/70', 'w-1/2 bg-emerald-500/70', 'w-3/5 bg-foreground/10']
  return (
    <div className="flex size-full flex-col justify-center gap-1.5 px-[18%]">
      {rows.map((r, i) => (
        <div key={i} className={`h-1.5 rounded-full ${r}`} />
      ))}
    </div>
  )
}

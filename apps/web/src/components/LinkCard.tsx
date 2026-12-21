import { useEffect, useState } from 'react'
import { GlobeIcon } from 'lucide-react'
import type { LinkCard as Card } from '@dorks/shared'
import type { MarkdownLinkCardProps } from '@dorks/ui/markdown'
import { useOptionalDorksClient } from '@dorks/client/react'
import { THUMB_WIDTH } from '../lib/images'
import { SessionImage } from './SessionImage'

// A link a dork shared with link_share (`[text](https://… "dorks-link")`, packages/shared cards.ts): a card with the page's site and
// domain, title, description and picture (a chat image the server kept, so the viewer never loads the page's host), opening the link in a new tab. The card's details come from the server
// (GET /api/links, apps/cloud/src/runtime/linkCards.ts); until they arrive, or when the page could not be read, or on a server that has
// no such route, it shows the link's own text and domain, so it is never a broken box.

const domainOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

/** What the card shows: the page's details once read, else the link's own text and domain. */
function shown(url: string, text: string, card: Card | undefined) {
  const domain = card?.domain ?? domainOf(url)
  const read = card?.unfurled ? card : undefined
  const site = card?.siteName && card.siteName.toLowerCase() !== domain.toLowerCase() ? card.siteName : undefined
  return { domain, title: read?.title || text || domain, description: read?.description, site, imageId: read?.imageId }
}

export function LinkCard({ url, text, className }: MarkdownLinkCardProps & { className?: string }) {
  const client = useOptionalDorksClient()
  const [card, setCard] = useState<Card>()
  const [imageFailed, setImageFailed] = useState(false)
  useEffect(() => {
    if (!client) return
    let live = true
    setCard(undefined)
    setImageFailed(false)
    client.actions.linkCard(url).then(
      (c) => live && setCard(c),
      () => {}, // the fallback stays
    )
    return () => {
      live = false
    }
  }, [client, url])

  const { domain, title, description, site, imageId } = shown(url, text, card)
  // The page's picture as Dorks keeps it (the server fetched it when the link was shared), never from the page's own host.
  const image = imageId && client ? client.actions.imageUrl(imageId, THUMB_WIDTH) : undefined
  // With a picture, Messages-style: the picture across the top, then the title and the domain. Without one (or when it fails to
  // load), the text card: domain, title and description. Either way the whole card is the link.
  const picture = image && !imageFailed ? image : undefined
  const domainLine = (
    <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
      <GlobeIcon aria-hidden className="size-3 shrink-0" />
      <span className="truncate">{site ? `${site} · ${domain}` : domain}</span>
    </span>
  )
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer noopener"
      data-testid="link-card"
      data-unfurled={card?.unfurled ? 'true' : 'false'}
      className={`group/link-card my-(--card-gap,0.25rem) flex w-full max-w-[28rem] min-w-0 flex-col overflow-hidden rounded-[12px] border border-border bg-background text-left no-underline outline-none transition-colors hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/30 ${className ?? ''}`}
    >
      {picture && (
        // Open Graph pictures are 1.91:1 by convention; cover crops any other shape. On white in both themes: a transparent one is
        // drawn for a light page, and would vanish on the dark one.
        <SessionImage src={picture} alt="" decoding="async" onError={() => setImageFailed(true)} className="block aspect-[1.91/1] w-full border-b border-border bg-white object-cover" />
      )}
      <span className="flex min-w-0 flex-1 flex-col justify-between gap-0.5 px-3 py-2.5">
        {!picture && domainLine}
        <span className="line-clamp-2 text-sm font-medium text-foreground [overflow-wrap:anywhere]">{title}</span>
        {!picture && description && <span className="line-clamp-2 text-xs text-muted-foreground [overflow-wrap:anywhere]">{description}</span>}
        {picture && domainLine}
      </span>
    </a>
  )
}

import { useEffect, useState } from 'react'
import { GlobeIcon } from 'lucide-react'
import type { LinkCard as Card } from '@dorks/shared'
import type { MarkdownLinkCardProps } from '@dorks/ui/markdown'
import { useOptionalDorksClient } from '@dorks/client/react'

// A link a dork shared with link_share (`[text](https://… "dorks-link")`, packages/shared cards.ts): a card with the page's site and
// domain, title, description and image, opening the link in a new tab. The card's details come from the server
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
  return { domain, title: read?.title || text || domain, description: read?.description, site, image: read?.image }
}

export function LinkCard({ url, text }: MarkdownLinkCardProps) {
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

  const { domain, title, description, site, image } = shown(url, text, card)
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer noopener"
      data-testid="link-card"
      data-unfurled={card?.unfurled ? 'true' : 'false'}
      className="group/link-card my-1 flex w-full max-w-[28rem] min-w-0 items-stretch gap-3 overflow-hidden rounded-[12px] border border-border bg-background p-3 text-left no-underline outline-none transition-colors hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/30"
    >
      <span className="flex min-w-0 flex-1 flex-col justify-center gap-0.5">
        <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          <GlobeIcon aria-hidden className="size-3 shrink-0" />
          <span className="truncate">{site ? `${site} · ${domain}` : domain}</span>
        </span>
        <span className="line-clamp-2 text-sm font-medium text-foreground [overflow-wrap:anywhere]">{title}</span>
        {description && <span className="line-clamp-2 text-xs text-muted-foreground [overflow-wrap:anywhere]">{description}</span>}
      </span>
      {image && !imageFailed && (
        <img
          src={image}
          alt=""
          decoding="async"
          referrerPolicy="no-referrer"
          // Open Graph images are 1.91:1 by convention, so the whole picture shows, small. On white in both themes: a transparent one
          // is drawn for a light page, and would vanish on the dark one.
          onError={() => setImageFailed(true)}
          className="aspect-[1.91/1] w-30 shrink-0 self-center rounded-[8px] bg-white object-cover outline outline-1 -outline-offset-1 outline-black/10 dark:outline-white/10"
        />
      )}
    </a>
  )
}

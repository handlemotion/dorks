"use client"

import * as React from "react"
import { cn } from "cn"
import { escapeHtml } from "@pierre/words/html"
import { defaultUrlTransform, Markdown as Words, type Components, type PluginConfig, type ReactiveIslands } from "@pierre/words/react"

/** A fenced code block: its code (no trailing newline), the fence's language (`""` when it has none), and whether the fence is still open. */
type MarkdownCodeBlockProps = { code: string; language: string; incomplete: boolean }
/** A markdown image, its source as written (not checked: the component decides what it can load). */
type MarkdownImageProps = { src: string; alt: string }
/** A markdown link whose target is a file path (`[notes.md](docs/notes.md)`, `/tmp/card.png`): the path and the link's text. */
type MarkdownFileLinkProps = { path: string; text: string }
/** A link card (`[text](https://… "dorks-link")`, @dorks/shared LINK_CARD): the link's URL and its text. */
type MarkdownLinkCardProps = { url: string; text: string }
/**
 * An inline reference (@dorks/shared references.ts): a web link (`https://…`) or a worker (`dorks-worker:<id>`, what worker_share
 * returns) written as a link in a sentence, with the link's words.
 */
type MarkdownReferenceProps = { href: string; text: string }

// Shiki is most of this component's weight and only draws the default code block: it loads with the first fence that uses it, so a
// caller that brings its own code block (the app's Pierre-drawn ones) never loads it.
const ShikiCodeBlock = React.lazy(() => import("./markdown-code-block"))

function MarkdownCodeBlock(props: MarkdownCodeBlockProps) {
  return (
    <React.Suspense fallback={<pre className="my-4 overflow-x-auto rounded-lg bg-background p-4 font-mono text-sm">{props.code}</pre>}>
      <ShikiCodeBlock {...props} />
    </React.Suspense>
  )
}

function MarkdownImage({ src, alt }: MarkdownImageProps) {
  const safe = defaultUrlTransform(src)
  return safe ? <img src={safe} alt={alt} loading="lazy" className="max-w-full rounded-lg" /> : null
}

/*
 * Words (`@pierre/words`) parses and streams the markdown into the DOM itself; React only owns the container. Code blocks and images
 * are React components, so they render as Words "islands": each is a host element Words keeps across streamed updates (patching its
 * data in place), and React mounts the component into it with a portal. Every island of a kind shares the id `[name`, which Words
 * numbers by position, so a streaming fence keeps its component (and its state) from first line to closing fence.
 */
const CODE = "md-code"
const IMAGE = "md-image"
const FILE = "md-file"
const LINK_CARD = "md-link-card"
/** The title that makes a link a card (@dorks/shared `LINK_CARD`; this package does not depend on it). */
const LINK_CARD_TITLE = "dorks-link"
const REFERENCE = "md-ref"
/** The scheme of a worker reference's target (@dorks/shared `WORKER_ATTACHMENT`). */
const WORKER_SCHEME = "dorks-worker:"
const workerOf = (prefix: string) => (href: string) => {
  const id = href.startsWith(prefix) ? href.slice(prefix.length) : ""
  return /^[A-Za-z0-9_-]{1,64}$/.test(id) ? id : undefined
}
// Words keeps only the hrefs on its own allow-list, so a worker target travels as a fragment (which always passes) to the link hooks.
const WORKER_HREF = "#md-worker:"
const workerId = workerOf(WORKER_HREF)

function island(tag: "div" | "span", name: string, data: Record<string, unknown>) {
  const id = `[${name}`
  const json = escapeHtml(JSON.stringify({ id, ...data }))
  return `<${tag} data-words-island="${name}" data-words-island-id="${id}" data-words-island-data="${json}"><${tag} data-words-island-content></${tag}><${tag} data-words-island-fallback></${tag}></${tag}>`
}

// Every fence, whatever its language (Words looks a renderer up with `language.includes(lang)`). Module-level: Words compares plugins
// by their render function, and a new one would reformat the whole message.
const ANY_LANGUAGE = { includes: () => true, toString: () => "*" } as unknown as string[]
const PLUGINS: PluginConfig = {
  renderers: [
    {
      language: ANY_LANGUAGE,
      render: ({ code, language, isIncomplete }) => island("div", CODE, { code: code.replace(/\n$/, ""), language: language === "text" ? "" : language, incomplete: isIncomplete }),
    },
  ],
}

// Words checks image sources against its own allow-list (http(s) and relative). Agents also paste `data:image/` screenshots and ids
// the app resolves, so every source is passed through as a fragment, which always passes, and the image component judges it.
const SRC_PREFIX = "#md-src:"
// A worker reference's `dorks-worker:` target is kept too: the link hooks below turn it into a reference or plain words, never a dead link.
const workerTarget = workerOf(WORKER_SCHEME)
const urlTransform = (url: string, key: "href" | "src") => {
  if (key === "src") return SRC_PREFIX + encodeURIComponent(url)
  const worker = workerTarget(url)
  return worker ? WORKER_HREF + worker : defaultUrlTransform(url)
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", "#x27": "'" }
const decode = (s: string) => s.replace(/&(amp|lt|gt|quot|#39|#x27);/g, (_, e: string) => ENTITIES[e])
const attr = (html: string, name: string) => decode(new RegExp(` ${name}="([^"]*)"`).exec(html)?.[1] ?? "")

/**
 * The file a link's target names, or undefined for anything else: a URL with a scheme (http, mailto…), `//host`, an anchor or a
 * query. `file://` is a file too. A line anchor (`#L10`) is dropped; only explicit links count, never a path in inline code.
 */
function filePath(href: string): string | undefined {
  let h = href.trim()
  if (/^file:\/\//i.test(h)) h = h.slice(7)
  else if (!h || /^[a-z][a-z0-9+.-]*:/i.test(h) || /^(#|\?|\/\/)/.test(h)) return undefined
  h = h.replace(/[#?].*$/, "")
  try {
    h = decodeURIComponent(h)
  } catch {
    /* a lone % is part of the name */
  }
  return h || undefined
}

/** Adds classes (and any other attributes) to the element's opening tag. Words writes no class of its own. */
const withAttrs = (attrs: string) => (html: string) => html.replace(/^<([a-z0-9]+)/, `<$1 ${attrs}`)
const withClass = (className: string) => withAttrs(`class="${className}"`)

// Links are quiet: the text's own colour a little dimmer, medium, underlined only on hover and focus. They open in a new tab: in the
// desktop app the shell hands them to the default browser (boot.rs, `on_new_window`). Where the caller draws references (`reference`),
// a web link is one of those instead, with its icon.
const LINK = withAttrs(
  'target="_blank" rel="noreferrer" class="wrap-anywhere rounded-[3px] font-medium text-[color-mix(in_oklab,currentColor_72%,transparent)] no-underline decoration-current/50 underline-offset-2 outline-none hover:underline focus-visible:underline"',
)

// Quiet type (DESIGN.md): headings are medium, never bold, and stay near the body size; hierarchy is size, colour and spacing.
// Hooks return HTML strings: Words renders no React elements of its own.
const COMPONENTS: Components = {
  h1: withClass("mt-5 mb-1.5 font-medium text-lg"),
  h2: withClass("mt-5 mb-1.5 font-medium text-base"),
  h3: withClass("mt-4 mb-1 font-medium text-base"),
  h4: withClass("mt-4 mb-1 font-medium text-sm"),
  h5: withClass("mt-4 mb-1 font-medium text-sm"),
  h6: withClass("mt-4 mb-1 font-medium text-sm text-muted-foreground"),
  strong: withClass("font-medium"),
  // Markers outside the text, in the list's own padding: a wrapped item's next lines start under its text, not under the bullet.
  ul: withClass("list-outside list-disc whitespace-normal pl-5"),
  ol: withClass("list-outside list-decimal whitespace-normal pl-6"),
  li: withClass("py-1 [&>p]:inline"),
  blockquote: withClass("my-4 border-muted-foreground/30 border-l-4 pl-4 text-muted-foreground italic"),
  hr: withClass("my-6 border-border"),
  inlineCode: withClass("rounded-sm bg-muted px-1 py-0.5 font-mono text-[0.9em]"),
  a: LINK,
  // Just the table in one 6px border: it scrolls sideways when wide, with a header fill and row rules.
  table: (html) => `<div class="my-4 overflow-x-auto rounded-md border border-border">${withClass("w-full divide-y divide-border")(html)}</div>`,
  thead: withClass("bg-muted/80"),
  tbody: withClass("divide-y divide-border"),
  tr: withClass("border-border"),
  th: withClass("whitespace-nowrap px-4 py-2 text-left font-medium text-sm"),
  td: withClass("px-4 py-2 text-sm"),
  // A paragraph of nothing but images is a row of them, wrapping. Still a block, so it keeps the paragraph gap below as well as above.
  p: (html) => (html.replace(IMAGE_ISLANDS, "").replace(/^<p data-markdown="p">\s*<\/p>$/, "") === "" ? withClass("flex flex-wrap items-start gap-2")(html) : html),
  img: (html) => {
    const src = attr(html, "src")
    return island("span", IMAGE, { src: src.startsWith(SRC_PREFIX) ? decodeURIComponent(src.slice(SRC_PREFIX.length)) : src, alt: attr(html, "alt") })
  },
}

// A worker reference where references are not drawn reads as its words, never as a link that goes nowhere.
const workerWords = (rest: (html: string) => string) => (html: string) => (workerId(attr(html, "href")) ? `<span class="font-medium">${escapeHtml(linkText(html))}</span>` : rest(html))

const linkText = (html: string) => decode(html.replace(/^<a[^>]*>|<\/a>$/g, "").replace(/<[^>]*>/g, "")).trim()

// An agent's message (`fileLinks`): a link to a file on its box is a file island, which the caller draws and opens; other links as above.
const fileLink = (rest: (html: string) => string) => (html: string) => {
  const path = filePath(attr(html, "href"))
  if (!path) return rest(html)
  return island("span", FILE, { path, text: linkText(html) || path })
}

// A link titled `dorks-link` (a dork's link_share) is a link card island when the caller draws cards; any other link goes to `rest`.
const linkCard = (rest: (html: string) => string) => (html: string) => {
  const href = attr(html, "href")
  if (attr(html, "title") !== LINK_CARD_TITLE || !/^https?:\/\//i.test(href)) return rest(html)
  return island("span", LINK_CARD, { url: href, text: linkText(html) })
}

// A web link or a worker (`dorks-worker:`) is a reference island when the caller draws references, inline in its sentence; an anchor,
// mailto: and the like go to `rest`.
const reference = (rest: (html: string) => string) => (html: string) => {
  const href = attr(html, "href")
  const worker = workerId(href)
  if (worker) return island("span", REFERENCE, { href: WORKER_SCHEME + worker, text: linkText(html) })
  if (!/^https?:\/\//i.test(href)) return rest(html)
  return island("span", REFERENCE, { href, text: linkText(html) })
}

// Module-level, one per combination: Words compares hooks by identity, and a new set would reformat the whole message.
const HOOKS = new Map<number, Components>()
function components(file: boolean, card: boolean, ref: boolean): Components {
  const key = Number(file) | (Number(card) << 1) | (Number(ref) << 2)
  let set = HOOKS.get(key)
  if (!set) {
    let a = workerWords(LINK)
    if (ref) a = reference(a)
    if (file) a = fileLink(a)
    if (card) a = linkCard(a)
    HOOKS.set(key, (set = { ...COMPONENTS, a }))
  }
  return set
}

// The paragraph hook can see its images before or after the image hook has made them islands (it depends on the options): match both.
const IMAGE_ISLANDS = new RegExp(`<img data-markdown="img"[^>]*>|<span data-words-island="${IMAGE}"[^>]*><span data-words-island-content></span><span data-words-island-fallback></span></span>`, "g")

// A line of nothing but images, and a fence's opening or closing line (its marker, so only the same kind and length closes it).
const IMAGE_LINE = /^ {0,3}(?:!\[[^\]]*\]\([^)]*\)[ \t]*)+$/
const FENCE = /^ {0,3}(`{3,}|~{3,})/

/**
 * Images on lines of their own with only blank lines between them (an agent sharing screenshots one per paragraph) become one
 * paragraph, so they sit side by side and wrap like a row of images instead of stacking. Fenced code is left as written.
 */
function joinImageRuns(text: string): string {
  if (!text.includes("![")) return text
  const lines = text.split("\n")
  const out: string[] = []
  let fence = ""
  let blanks: string[] = []
  let afterImage = false
  for (const line of lines) {
    const marker = FENCE.exec(line)?.[1]
    if (fence) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length) fence = ""
    } else if (marker) fence = marker
    else if (!line.trim()) {
      blanks.push(line)
      continue
    } else if (IMAGE_LINE.test(line)) {
      if (!afterImage) out.push(...blanks)
      blanks = []
      out.push(line)
      afterImage = true
      continue
    }
    out.push(...blanks, line)
    blanks = []
    afterImage = false
  }
  out.push(...blanks)
  return out.join("\n")
}

const str = (value: unknown) => (typeof value === "string" ? value : "")

// Words renders into the container itself (no ref, no children) and uses the animation callbacks for its stream.
type MarkdownProps = Omit<React.HTMLAttributes<HTMLDivElement>, "children" | "dangerouslySetInnerHTML" | "onAnimationStart" | "onAnimationEnd"> & {
  children?: string
  /** True while the text is still streaming in: unfinished emphasis, code and links render as if closed, unfinished images wait. */
  isAnimating?: boolean
  /** Draws fenced code blocks. Pass a module-level component: a new one redraws the message. */
  codeBlock?: React.ComponentType<MarkdownCodeBlockProps>
  /** Draws images. Pass a module-level component: a new one redraws the message. */
  image?: React.ComponentType<MarkdownImageProps>
  /** Draws links to file paths (an agent's files on its box) instead of plain links. Pass a module-level component. */
  fileLink?: React.ComponentType<MarkdownFileLinkProps>
  /** Draws link cards (links titled `dorks-link`) instead of plain links. Pass a module-level component. */
  linkCard?: React.ComponentType<MarkdownLinkCardProps>
  /** Draws web links and workers (`dorks-worker:` links) inline in the sentence, with an icon; without it they are plain links and words. Module-level. */
  reference?: React.ComponentType<MarkdownReferenceProps>
}

function Markdown({
  className,
  children = "",
  isAnimating = false,
  codeBlock: Code = MarkdownCodeBlock,
  image: Image = MarkdownImage,
  fileLink: FileLink,
  linkCard: LinkCard,
  reference: Reference,
  ...props
}: MarkdownProps) {
  const islands = React.useMemo<ReactiveIslands>(
    () => ({
      [CODE]: { render: (d) => <Code code={str(d.code)} language={str(d.language)} incomplete={d.incomplete === true} /> },
      [IMAGE]: { inline: true, render: (d) => <Image src={str(d.src)} alt={str(d.alt)} /> },
      ...(FileLink ? { [FILE]: { inline: true, render: (d) => <FileLink path={str(d.path)} text={str(d.text)} /> } } : {}),
      ...(LinkCard ? { [LINK_CARD]: { inline: true, render: (d) => <LinkCard url={str(d.url)} text={str(d.text)} /> } } : {}),
      ...(Reference ? { [REFERENCE]: { inline: true, render: (d) => <Reference href={str(d.href)} text={str(d.text)} /> } } : {}),
    }),
    [Code, Image, FileLink, LinkCard, Reference],
  )
  return (
    <Words
      data-slot="markdown"
      isAnimating={isAnimating}
      components={components(!!FileLink, !!LinkCard, !!Reference)}
      plugins={PLUGINS}
      islands={islands}
      urlTransform={urlTransform}
      controls={false}
      lineNumbers={false}
      className={cn("cn-markdown w-full min-w-0 space-y-4 overflow-hidden whitespace-normal [&>*:first-child]:mt-0 [&>*:last-child]:mb-0", className)}
      {...props}
    >
      {joinImageRuns(children)}
    </Words>
  )
}

export { joinImageRuns, Markdown, type MarkdownCodeBlockProps, type MarkdownFileLinkProps, type MarkdownImageProps, type MarkdownLinkCardProps, type MarkdownReferenceProps }

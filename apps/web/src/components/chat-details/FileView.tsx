import { useEffect, useMemo, useState } from 'react'
import { useTheme } from 'next-themes'
import type { OpenedFile } from '@dorks/client'
import { EmptyState } from '../EmptyState'
import { AgentMarkdown } from '../ChatBlock'
import { File } from '../diffs'
import { PanelLoader } from '@dorks/ui/dork-loader'

// A file the agent linked in a message (FileLink), in its own Chat details tab: read once from the session's box when the tab shows
// (GET /api/dorks/:id/workspace/open), read-only. Markdown is drawn as markdown, other text as highlighted code, images as images.
// Editing is the Files tab's.

type State = { state: 'loading' } | { state: 'done'; file: OpenedFile } | { state: 'error'; code?: string; message: string }

const human = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`)
const MARKDOWN = /\.(md|mdx|markdown)$/i

export function FileView({ path, read }: { path: string; read?: (path: string) => Promise<OpenedFile> }) {
  const [s, setS] = useState<State>({ state: 'loading' })
  useEffect(() => {
    if (!read) return
    let live = true
    setS({ state: 'loading' })
    read(path).then(
      (file) => live && setS({ state: 'done', file }),
      (e: unknown) => live && setS({ state: 'error', code: (e as { code?: string })?.code, message: e instanceof Error ? e.message : 'Something went wrong' }),
    )
    return () => {
      live = false
    }
  }, [path, read])
  const shown = s.state === 'done' ? s.file.path : path
  const slash = shown.lastIndexOf('/')
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-10 shrink-0 items-center border-b border-border px-(--details-text)">
        <span className="min-w-0 flex-1 truncate font-mono text-xs" title={shown}>
          <span className="text-muted-foreground">{shown.slice(0, slash + 1)}</span>
          {shown.slice(slash + 1)}
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-auto has-[>[data-slot=empty]]:flex has-[>[data-slot=empty]]:flex-col">
        <Body s={read ? s : { state: 'error', message: 'Files open here from a worker in a sandbox.' }} />
      </div>
    </div>
  )
}

function Body({ s }: { s: State }) {
  if (s.state === 'loading') return <PanelLoader label="Opening the file" />
  if (s.state === 'error') {
    if (s.code === 'sleeping') return <EmptyState figure="format" title="Sandbox asleep" description="Its files open here while it is awake." />
    return <EmptyState figure="format" title="Couldn't open this file" description={s.message} />
  }
  const { file } = s
  if (file.kind === 'image')
    return (
      <div className="flex justify-center p-(--details-text)">
        <img src={`data:${file.mime};base64,${file.data}`} alt={file.path} className="max-w-full rounded-[8px]" />
      </div>
    )
  if (file.kind === 'text')
    return MARKDOWN.test(file.path) ? (
      <div data-selectable className="px-(--details-text) py-4">
        <AgentMarkdown className="text-sm">{file.contents}</AgentMarkdown>
      </div>
    ) : (
      <Code path={file.path} contents={file.contents} />
    )
  return (
    <EmptyState
      figure="format"
      title="Can't show this file here"
      description={file.kind === 'binary' ? `It is a binary file (${human(file.size)}).` : `It is ${human(file.size)}; files up to 700 KB open here.`}
    />
  )
}

function Code({ path, contents }: { path: string; contents: string }) {
  const { resolvedTheme } = useTheme()
  const options = useMemo(() => ({ disableFileHeader: true, overflow: 'scroll' as const, themeType: (resolvedTheme === 'dark' ? 'dark' : 'light') as 'dark' | 'light' }), [resolvedTheme])
  return (
    <div data-selectable className="min-h-full [--diffs-bg:var(--background)] [--diffs-font-family:var(--font-mono)] [--diffs-font-size:12px] [--diffs-line-height:20px]">
      <File file={{ name: path, contents }} options={options} fallback={<pre className="px-4 py-2 font-mono text-xs leading-5 whitespace-pre">{contents}</pre>} />
    </div>
  )
}

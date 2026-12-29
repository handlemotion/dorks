import { useState } from 'react'
import { toast } from 'sonner'
import { DownloadIcon, FileIcon, FileTextIcon, LoaderCircleIcon, TableIcon } from '@dorks/ui/icons'
import { ApiError, type DorksClient } from '@dorks/client'
import { useOptionalDorksClient } from '@dorks/client/react'
import { fileSizeLabel, type SharedFile } from '@dorks/shared'
import { isDesktop } from '../lib/desktop'
import { onPhone, shareFileOnPhone } from '../phone/files'

// A file a dork gave the user (`file_share`, @dorks/shared fileMarkdown): its kind, name and size. A press downloads it: a browser
// saves it, the Mac app puts it in Downloads and shows it in Finder, the iPhone app opens the share sheet (Save to Files, AirDrop…).

const TABLES = new Set(['xlsx', 'xls', 'csv', 'tsv', 'numbers', 'ods'])
const TEXTS = new Set(['md', 'txt', 'doc', 'docx', 'pdf', 'rtf', 'pages', 'html'])

export function SharedFileCard({ file }: { file: SharedFile }) {
  const client = useOptionalDorksClient()
  const [busy, setBusy] = useState(false)
  const ext = /\.([A-Za-z0-9]{1,10})$/.exec(file.name)?.[1]?.toLowerCase()
  const Icon = ext && TABLES.has(ext) ? TableIcon : ext && TEXTS.has(ext) ? FileTextIcon : FileIcon
  const download = async () => {
    if (!client || busy) return
    setBusy(true)
    try {
      await save(client, file)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not download the file')
    } finally {
      setBusy(false)
    }
  }
  return (
    <button
      type="button"
      data-testid="shared-file"
      aria-label={`Download ${file.name}`}
      aria-busy={busy}
      onClick={() => void download()}
      className="my-0.5 inline-flex w-72 max-w-full min-w-0 cursor-pointer items-center gap-3 rounded-[12px] border border-border bg-background px-3 py-2.5 text-left align-top text-foreground outline-none hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/30"
    >
      <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-[8px] bg-muted text-muted-foreground">
        <Icon className="size-4" />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm font-medium">{file.name}</span>
        <span className="truncate text-xs text-muted-foreground">{[ext?.toUpperCase(), fileSizeLabel(file.size)].filter(Boolean).join(' · ')}</span>
      </span>
      {busy ? <LoaderCircleIcon aria-hidden className="size-4 shrink-0 animate-spin text-muted-foreground" /> : <DownloadIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
    </button>
  )
}

async function save(client: DorksClient, file: SharedFile) {
  if (onPhone()) return shareFileOnPhone(file)
  if (isDesktop()) {
    await client.actions.saveFile(file.id, file.name).catch((e: unknown) => {
      // The interface updates on its own, ahead of the app: an older app has no way to save a file yet.
      if (e instanceof ApiError && e.status === 404 && !/no longer/.test(e.message)) throw new Error('Update Dorks to save files on this Mac')
      throw e
    })
    toast.success('Saved to Downloads')
    return
  }
  const blob = await client.actions.downloadFile(file.id).catch((e: unknown) => {
    if (e instanceof ApiError && e.status === 404) throw new Error('This file is no longer available')
    throw e
  })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = file.name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

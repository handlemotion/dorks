import { lazy, Suspense, type ComponentProps, type ReactNode } from 'react'
import type { File as PierreFile, MultiFileDiff as PierreMultiFileDiff, PatchDiff as PierrePatchDiff } from '@pierre/diffs/react'

// Pierre, its highlighter and the editor load when a diff, file or highlighted code is drawn.
const load = () => import('./pierre')
const LazyPatchDiff = lazy(() => load().then((m) => ({ default: m.PatchDiff })))
const LazyMultiFileDiff = lazy(() => load().then((m) => ({ default: m.MultiFileDiff })))
const LazyFile = lazy(() => load().then((m) => ({ default: m.File })))
const LazyFileEditor = lazy(() => load().then((m) => ({ default: m.FileEditor })))

export function PatchDiff({ fallback, ...props }: ComponentProps<typeof PierrePatchDiff> & { fallback?: ReactNode; pool?: boolean }) {
  return (
    <Suspense fallback={fallback}>
      <LazyPatchDiff {...props} />
    </Suspense>
  )
}

/** A highlighted file (a code fence in a message, CodeBlockCard); `fallback` shows until Pierre has loaded. */
export function File({ fallback, ...props }: ComponentProps<typeof PierreFile> & { fallback?: ReactNode }) {
  return (
    <Suspense fallback={fallback}>
      <LazyFile {...props} />
    </Suspense>
  )
}

/** A file open for editing (Pierre's editor); `fallback` shows until Pierre has loaded. */
export function FileEditor({ fallback, ...props }: ComponentProps<typeof PierreFile> & { fallback?: ReactNode }) {
  return (
    <Suspense fallback={fallback}>
      <LazyFileEditor {...props} />
    </Suspense>
  )
}

export function MultiFileDiff(props: ComponentProps<typeof PierreMultiFileDiff>) {
  return (
    <Suspense>
      <LazyMultiFileDiff {...props} />
    </Suspense>
  )
}

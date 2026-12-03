import { useEffect } from 'react'
import type { RunView } from '@dorks/client'
import { useOptionalDorksClient, useStoreValue } from '@dorks/client/react'

const NO_RUNS = { subscribe: () => () => {}, getSnapshot: () => undefined }
const RUN_REFRESH_MS = 3_000

/** The current run record shared by the chat card and the log. Null means it is absent from run history. */
export function useRun(buildId?: string, runId?: string): RunView | null | undefined {
  const client = useOptionalDorksClient()
  const query = buildId && runId ? client?.runs(buildId) : undefined
  const state = useStoreValue(query ?? NO_RUNS)
  const run = state?.data ? (state.data.find((row) => row.id === runId) ?? null) : undefined
  const live = run?.status === 'queued' || run?.status === 'running'
  useEffect(() => {
    if (!query || !live) return
    // Local changes invalidate this query. Cloud runs can advance between chat events, including while the session sleeps.
    const refresh = () => {
      if (!document.hidden) query.prefetch()
    }
    const timer = setInterval(refresh, RUN_REFRESH_MS)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [query, live])
  return run
}

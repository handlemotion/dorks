import { useEffect, useState } from 'react'

export function useCopyFeedback() {
  const [copies, setCopies] = useState(0)
  useEffect(() => {
    if (!copies) return
    const timer = window.setTimeout(() => setCopies(0), 1500)
    return () => window.clearTimeout(timer)
  }, [copies])
  return { copied: copies > 0, markCopied: () => setCopies((count) => count + 1) }
}

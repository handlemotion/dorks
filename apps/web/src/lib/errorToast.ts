import { useEffect } from 'react'
import { toast } from 'sonner'

/** Reports failures that arrive through reactive data instead of a submit handler. */
export function useErrorToast(message: string | null | undefined) {
  useEffect(() => {
    if (message) toast.error(message, { id: message })
  }, [message])
}

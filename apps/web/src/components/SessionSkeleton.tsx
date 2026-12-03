import { Skeleton } from 'skullet/react'

/**
 * A session's transcript while it loads: a short exchange laid out as the transcript lays out messages (a user bubble, then the
 * agent's unbubbled reply), which skullet measures and draws as bars in the same places, so nothing moves when the session arrives.
 */
export function SessionSkeleton() {
  return (
    <Skeleton loading label="Loading session">
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-6 pt-6 text-(length:--text-message) sm:px-10">
        <p className="ml-auto max-w-[80%] rounded-[10px] bg-user-bubble px-3 py-2 text-user-bubble-foreground">Tighten the checkout flow and open a pull request</p>
        <div className="flex flex-col gap-3">
          <p>I read the checkout components and the tests around them, then moved the address step ahead of payment.</p>
          <p>The pull request is open and its checks are running.</p>
        </div>
        <p className="ml-auto max-w-[80%] rounded-[10px] bg-user-bubble px-3 py-2 text-user-bubble-foreground">Add a screenshot of the new step</p>
        <p>Here is the address step on a phone and on a laptop.</p>
      </div>
    </Skeleton>
  )
}

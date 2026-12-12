import * as React from "react"

/** What a local boundary hands its reporter: the error and which piece of the UI it dropped. */
export type BoundaryReport = { name: string; componentStack?: string | null }
type Reporter = (error: unknown, report: BoundaryReport) => void

let reporter: Reporter = (error, { name }) => console.error(`[${name}] dropped after an error`, error)

/** Where dropped pieces are reported (the app points this at Sentry when it runs one). */
export function setBoundaryReporter(next: Reporter) {
  reporter = next
}

/**
 * A local error boundary: when something inside throws while rendering, it drops just that piece (renders `fallback`, nothing by
 * default), reports the error and leaves the rest of the app running. Menus, popovers, dialogs and sheets wrap their portal in one,
 * so a broken popup never reaches the root "Something went wrong" screen. The piece stays dropped until the boundary remounts or
 * `resetKey` changes, so a popup that throws on every render is reported once, not in a loop.
 */
export class LocalBoundary extends React.Component<{ name: string; fallback?: React.ReactNode; resetKey?: unknown; children?: React.ReactNode }, { failed: boolean; resetKey?: unknown }> {
  state = { failed: false, resetKey: this.props.resetKey }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  static getDerivedStateFromProps(props: { resetKey?: unknown }, state: { failed: boolean; resetKey?: unknown }) {
    return Object.is(props.resetKey, state.resetKey) ? null : { failed: false, resetKey: props.resetKey }
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo) {
    try {
      reporter(error, { name: this.props.name, componentStack: info.componentStack })
    } catch {
      // A failing reporter must not take the app down either.
    }
  }

  render() {
    return this.state.failed ? (this.props.fallback ?? null) : this.props.children
  }
}

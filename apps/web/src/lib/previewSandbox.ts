/**
 * The `sandbox` of an iframe showing a dev server preview (a page the agent controls, public on its hosted port). Everything a web
 * app usually needs, but never navigating the window it sits in: a preview must not replace the app (or the desktop shell's window)
 * with a page of its own. The page is on another origin, so `allow-same-origin` only keeps its own cookies and storage.
 */
export const PREVIEW_SANDBOX = 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads allow-pointer-lock'

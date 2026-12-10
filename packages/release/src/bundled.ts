// The release log inlined at build time (Vite's `?raw`), so the app's What's new menu needs no request.
import raw from "../../../apps/desktop/CHANGELOG.md?raw";
import { parseChangelog } from "./index";

// Pure: a build that never shows What's new (the iPhone thread) leaves the changelog out.
export const RELEASES = /* @__PURE__ */ parseChangelog(raw);

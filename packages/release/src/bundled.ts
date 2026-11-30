// The release log inlined at build time (Vite's `?raw`), so the app's What's new menu needs no request.
import raw from "../../../apps/desktop/CHANGELOG.md?raw";
import { parseChangelog } from "./index";

export const RELEASES = parseChangelog(raw);

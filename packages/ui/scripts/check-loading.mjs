// Fails on inline loading text in app code. House rule (README.md, "Design rules"): nothing says "Loading…" or spins in place of
// content; what loads shows the circle of dorks (@dorks/ui/dork-loader: DorkLoader full screen, PanelLoader in a panel or page), which
// fades in after a short wait so a fast load never flashes it.
//
//   node packages/ui/scripts/check-loading.mjs        (also run by `pnpm test` in packages/ui)
//
// Scans the apps' sources (web, desktop, site, mobile) and packages/ui. Flags, outside comments:
//   - "Loading…" / "Loading..." / "Loading older…" (any "Loading" phrase ending in an ellipsis),
//   - "Loading" as the visible text of an element (`>Loading`) or as a conditional's string (`? 'Loading`),
//   - a "Load older" / "Load more" button: older messages and pages load on scroll, with the dork's face pulsing while they come.
// An aria-label or a screen-reader label without an ellipsis ("Loading messages") is fine. A line carrying `loading-rule: allow`
// is skipped, with the reason beside it.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..")
const SCAN = ["apps/web/src", "apps/desktop/src", "apps/site/src", "apps/mobile/src", "packages/ui/src", "packages/client/src"]
const SKIP_DIRS = new Set(["node_modules", "dist", "generated"])
const SKIP_FILES = new Set(["routeTree.gen.ts"])
const EXT = /\.(tsx?|jsx?|mjs|astro|svelte|vue|html)$/
const TEST = /\.(test|spec)\.[jt]sx?$/
const RULES = [
  [/\bLoading\b[^'"`<>{}\n]*?(…|\.\.\.|&hellip;)/, 'a "Loading…" line'],
  [/>\s*Loading\b/, '"Loading" as the text of an element'],
  // Not a label prop (aria-label, a loader's `label`): that is what screen readers hear, never shown.
  [/^(?!.*\blabel=).*\?\s*['"`]Loading\b/, '"Loading" as a conditional\'s text'],
  [/>\s*Load (older|more)\b|['"`]Load (older|more)\b/i, 'a "Load older" button (load on scroll instead)'],
]
const COMMENT = /^\s*(\/\/|\*|\/\*|\{\/\*)/

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name) || SKIP_FILES.has(name)) continue
    const full = join(dir, name)
    if (statSync(full).isDirectory()) yield* walk(full)
    else if (EXT.test(name) && !TEST.test(name)) yield full
  }
}

const found = []
for (const base of SCAN) {
  const dir = join(root, base)
  if (!existsSync(dir)) continue
  for (const file of walk(dir)) {
    readFileSync(file, "utf8")
      .split("\n")
      .forEach((line, i) => {
        if (COMMENT.test(line) || line.includes("loading-rule: allow")) return
        const hit = RULES.find(([re]) => re.test(line))
        if (hit) found.push(`${relative(root, file)}:${i + 1}  ${hit[1]}: ${line.trim().slice(0, 110)}`)
      })
  }
}

if (found.length) {
  console.error(
    `Loading rule broken: no inline loading text. Show the circle of dorks instead (DorkLoader or PanelLoader from @dorks/ui/dork-loader; packages/ui/README.md, "Design rules").\n${found.map((f) => `  ${f}`).join("\n")}`,
  )
  process.exit(1)
}
console.log("loading rule: no inline loading text in app code")

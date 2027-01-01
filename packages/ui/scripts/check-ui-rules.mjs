// Fails when app code or the theme CSS uses a drop shadow or a font weight over medium (500). The UI rule is "no drop shadows, ever" (see README.md, "Design rules"): the
// theme switches every Tailwind shadow token off (src/theme.css), so a `shadow-*` class in the published shadcn files is
// a harmless no-op, but nothing WE write may use one.
//
//   node packages/ui/scripts/check-ui-rules.mjs        (also run by `pnpm test`)
//
// Scans: apps/web/src, apps/site/src (outside stageshow, components/ui, dev), apps/cloud/src, packages/ui/src/*.css and our app files
// in packages/ui/src outside components/ui and markdown.tsx (third-party sources kept as published). Flags `shadow-<anything but none>`,
// `box-shadow`, `drop-shadow`, `text-shadow`, `filter: drop-shadow(`, and font weights over medium (500). In `apps/cloud/src`, also flags
// hand-rolled interactive HTML controls (`<button>`, `<select>`, `<form>`) and inline `<svg>` icons so Worker endpoints never ship
// off-brand inline HTML UI instead of React (`apps/site` / `apps/web`) with `@dorks/ui`. A line carrying `ui-rules: allow` is skipped.
import { readdirSync, readFileSync, statSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..")
const SCAN = ["apps/web/src", "apps/site/src", "apps/cloud/src", "packages/ui/src"]
const SKIP_DIRS = new Set(["node_modules", "dist", "components/ui", "apps/site/src/components/stageshow", "apps/site/src/dev"])
const SKIP_FILES = new Set(["routeTree.gen.ts", "markdown.tsx"])
// Temporary until PR #1253 removes the legacy inline HTML consent screen from apps/cloud/src/mcp/oauth.ts.
const SKIP_CLOUD_HTML_FILES = new Set(["apps/cloud/src/mcp/oauth.ts"])
const EXT = /\.(css|tsx?|jsx?|mjs|astro)$/
const RULES = [
  [/(?<![\w-])shadow-(?!none\b)[\w[\]/.-]+/, "shadow utility class"],
  [/(?<![\w-])(box|drop|text)-shadow\b/, "box-shadow / drop-shadow / text-shadow"],
  [/(?<![\w-])inset-shadow-/, "inset-shadow utility class"],
  // Nothing heavier than medium (500).
  [/(?<![\w-])font-(semibold|bold|extrabold|black)\b/, "font weight over medium"],
  [/font-weight:\s*(bold|bolder|[6-9]00)\b/, "font weight over medium"],
]
const CLOUD_HTML_RULES = [[/<(button|select|form|svg)\b/i, "hand-rolled HTML control or inline SVG in Worker (build user-facing UI in React with @dorks/ui)"]]

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    const rel = relative(root, full)
    if (SKIP_FILES.has(name) || [...SKIP_DIRS].some((d) => rel === d || rel.startsWith(`${d}/`) || rel.includes(`/${d}`) || name === d)) continue
    if (statSync(full).isDirectory()) yield* walk(full)
    else if (EXT.test(name)) yield full
  }
}

const found = []
for (const base of SCAN) {
  for (const file of walk(join(root, base))) {
    const rel = relative(root, file)
    const rules = base === "apps/cloud/src" && !SKIP_CLOUD_HTML_FILES.has(rel) ? [...RULES, ...CLOUD_HTML_RULES] : RULES
    readFileSync(file, "utf8")
      .split("\n")
      .forEach((line, i) => {
        if (line.includes("ui-rules: allow")) return
        for (const [re, what] of rules) if (re.test(line)) found.push(`${rel}:${i + 1}  ${what}: ${line.trim().slice(0, 100)}`)
      })
  }
}

if (found.length) {
  console.error(`UI rule broken: no drop shadows, no weight over medium, and no hand-rolled HTML controls/SVGs in apps/cloud.\n${found.map((f) => `  ${f}`).join("\n")}`)
  process.exit(1)
}
console.log("ui rules: no shadows, no weight over medium, and no hand-rolled Worker HTML UI")

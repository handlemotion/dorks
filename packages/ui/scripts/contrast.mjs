// Contrast ratios (WCAG relative luminance) between the app's adjacent fills, so a border is only added where fill alone fails. The colours
// are read from src/styles.css (the preset) and src/theme.css (ours, which wins), so they follow the theme without being copied here.
//
//   node packages/ui/scripts/contrast.mjs
//
// Rule of thumb used in packages/ui/README.md: two adjacent fills separate on their own at >= 1.15:1. Below that, change the fill (never a drop
// shadow, and only as a last resort a hairline). Form controls keep their border regardless: WCAG 1.4.11 asks 3:1 for their boundary.
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const src = join(dirname(fileURLToPath(import.meta.url)), "../src")
const css = ["styles.css", "theme.css"].map((f) => readFileSync(join(src, f), "utf8")).join("\n")

/** The custom properties a theme sets, later blocks winning: light is `:root` and `html:root`, dark adds `.dark` and `html.dark` on top. */
function tokens(selectors) {
  const out = {}
  for (const [, selector, body] of css.matchAll(/^([^\n{}]*?)\s*\{([^{}]*)\}/gm)) {
    if (!selectors.includes(selector.trim())) continue
    for (const [, name, value] of body.matchAll(/--([\w-]+):\s*([^;]+);/g)) out[name] = value.trim()
  }
  return out
}

const clamp = (x) => Math.min(1, Math.max(0, x))
const fromSrgb = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)

/** A token's value as linear-light sRGB. Handles the forms the theme uses for fills: `#rrggbb` and opaque `oklch(L C h)`. */
function linear(value) {
  const hex = value.match(/^#([\da-f]{6})$/i)
  if (hex) return [0, 2, 4].map((i) => fromSrgb(parseInt(hex[1].slice(i, i + 2), 16) / 255))
  const ok = value.match(/^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/)
  if (!ok) throw new Error(`contrast.mjs cannot read ${value}`)
  const [L, C, h] = ok.slice(1).map(Number)
  const a = C * Math.cos((h * Math.PI) / 180)
  const b = C * Math.sin((h * Math.PI) / 180)
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s].map(clamp)
}

const luminance = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b
const ratio = (x, y) => {
  const [hi, lo] = [luminance(x), luminance(y)].sort((p, q) => q - p)
  return (hi + 0.05) / (lo + 0.05)
}

const PAIRS = [
  ["surface", "app", "surface vs app (raised panels, onboarding cards)"],
  ["foreground", "background", "body text vs main frame"],
]
const themes = { light: [":root", "html:root"], dark: [":root", "html:root", ".dark", "html.dark"] }

for (const [name, selectors] of Object.entries(themes)) {
  const t = tokens(selectors)
  console.log(`\n${name}`)
  for (const [a, b, label] of PAIRS) {
    const r = ratio(linear(t[a]), linear(t[b]))
    console.log(`  ${r.toFixed(2).padStart(5)}:1  ${label}${r >= 1.15 ? "" : "   (< 1.15: needs a hairline)"}`)
  }
}

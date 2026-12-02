// The agents' and GitHub's logos from svgl, light and dark where svgl ships both. `?url` so Vite (apps/web) and Astro (apps/site) both
// import them as plain URLs.
import { cn } from "cn"
import antigravity from "../assets/logos/antigravity.svg?url"
import claude from "../assets/logos/claude.svg?url"
import codexDark from "../assets/logos/codex_dark.svg?url"
import codexLight from "../assets/logos/codex_light.svg?url"
import devin from "../assets/logos/devin.svg?url"
import githubDark from "../assets/logos/github-dark.svg?url"
import githubLight from "../assets/logos/github-light.svg?url"
import grokDark from "../assets/logos/grok-dark.svg?url"
import grokLight from "../assets/logos/grok-light.svg?url"
import openaiDark from "../assets/logos/openai-dark.svg?url"
import openaiLight from "../assets/logos/openai-light.svg?url"
import opencodeDark from "../assets/logos/opencode-dark.svg?url"
import opencodeLight from "../assets/logos/opencode.svg?url"

export const LOGOS = {
  antigravity: { light: antigravity },
  claude: { light: claude },
  codex: { light: codexLight, dark: codexDark },
  devin: { light: devin },
  github: { light: githubLight, dark: githubDark },
  grok: { light: grokLight, dark: grokDark },
  openai: { light: openaiLight, dark: openaiDark },
  opencode: { light: opencodeLight, dark: opencodeDark },
} satisfies Record<string, { light: string; dark?: string }>

/** A logo from `LOGOS` (`<Logo {...LOGOS.github} />`), its dark file shown in the dark theme. */
export function Logo({ light, dark, alt = "", className }: { light: string; dark?: string; alt?: string; className?: string }) {
  if (!dark) return <img src={light} alt={alt} className={cn("size-4", className)} />
  return (
    <>
      <img src={light} alt={alt} className={cn("size-4 dark:hidden", className)} />
      <img src={dark} alt={alt} className={cn("hidden size-4 dark:block", className)} />
    </>
  )
}

/** The Dorks mark's silhouette, three stacked lobes in a 200×200 viewBox. */
export const DORKS_MARK_PATH =
  "M180 40c0-22.091-35.817-40-80-40S20 17.909 20 40c0 11.947 10.475 22.67 27.084 30C30.474 77.33 20 88.053 20 100s10.475 22.671 27.084 30C30.474 137.329 20 148.053 20 160c0 22.091 35.817 40 80 40s80-17.909 80-40c0-11.947-10.475-22.671-27.084-30C169.525 122.671 180 111.947 180 100s-10.475-22.67-27.084-30C169.525 62.67 180 51.947 180 40"

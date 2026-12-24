# @dorks/ui

shadcn/ui components (Base UI primitives), themed by one shadcn preset and our own theme layer (`src/theme.css`), plus the app's shared
`cn`, logos and markdown renderer. Components are third-party source kept as published: change tokens in `src/styles.css` and `src/theme.css`,
not the component files.

## Preset

| | |
|---|---|
| Preset code | `b1VlItxS` |
| Open in shadcn/create | https://ui.shadcn.com/create?preset=b1VlItxS |
| Style | `luma` (`base-luma` in `components.json`: soft, very round, light shadows) |
| Base color / theme | `neutral` |
| Icons | [Central Icons](https://centralicons.com), all through `@dorks/ui/icons` (`src/lib/icons.ts`); `node scripts/central-icons.mjs` copies in a new one |
| Font | Geist and Geist Mono (`@fontsource-variable/geist`, set in `src/styles.css`; the preset ships Inter) |
| Radius | `large` (`--radius: 0.875rem`) |
| Menus | `default` (solid, see rule 3 below), accent `subtle` |

Open the link to tweak it visually, then:

```sh
pnpm dlx shadcn@latest preset decode <code>               # what a code contains
pnpm dlx shadcn@latest preset resolve --cwd packages/ui   # which preset this project resolves to
```

`shadcn apply` and `shadcn init` need a framework they can detect, and this is a library. To move to a new preset: generate it in a scratch
Vite project (`pnpm dlx shadcn@latest init -t vite -p <code> --base base --no-monorepo -y`), copy its `:root`/`.dark`/`@theme inline` blocks into
`src/styles.css` (keep the `@import "./theme.css"` line), set `style` in `components.json` to `base-<style>`, then re-add the components from this
folder with `pnpm dlx shadcn@latest add <names> -y -o`. Do not run `shadcn init` here: it would overwrite `components.json` and the tokens.

## Design rules

UI rules: **no drop shadows, minimal borders, an opaque flat app, white user bubbles, 6px controls.** They are written down because they are easy to break
by accident, and `pnpm test` enforces the first one.

1. **No drop shadows, except dropdown menus and the page cards.** `components/ui/dropdown-menu.tsx` carries the one soft shadow, and the page, thread and details cards use it as the `--card-shadow` token (`styles.css`); nothing else (popovers, dialogs, bubbles) gets one. `src/theme.css` resets Tailwind's
   `--shadow-*`, `--inset-shadow-*`, `--drop-shadow-*` and `--text-shadow-*` theme namespaces, so a `shadow-*` class in the published shadcn
   files generates no CSS and those files stay unmodified. Focus rings stay (a ring on a
   focused control is not a shadow). `node packages/ui/scripts/check-ui-rules.mjs` (run by `pnpm test`) fails on `shadow-*`, `box-shadow`,
   `drop-shadow` and `text-shadow` in `apps/web/src`, `packages/ui/src/*.css` and our own files in `packages/ui/src`; the only allowed lines
   carry `ui-rules: allow` (the theme reset itself).
2. **Minimal borders.** Separate surfaces with fill and spacing. The default border colour (`--border`) is nearly transparent, the
   published components' 1px `ring-1` outlines on cards, popovers, menus and dialogs are switched off in the theme. A
   border is allowed only where fill contrast truly fails: form controls keep `--input` (light-theme input fill vs card is 1.07:1, and WCAG 1.4.11
   asks 3:1 for a control's boundary) and focus rings. Measure rather than guess: `node packages/ui/scripts/contrast.mjs` prints the contrast
   between the stacked surfaces; at or above **1.15:1** fill alone is enough, below that change the fill first.
3. **The app is solid and flat, never glass, and follows the app theme.** No `backdrop-filter`, no translucent surfaces and no native
   vibrancy: the main app frame is `--app` (the off white) in light and the dark base in dark, and the page, a dork's thread and its details are cards on it in
   `--surface` (white in light, a raised dark in dark; nothing is white in dark mode) with a hairline and `--card-shadow`. Onboarding
   sits on `--app` (`#f2f2f2` in light) with `--surface` (white in light) for the few raised things on it. The only translucent layer is
   the dim scrim behind a dialog or sheet. White on
   `#f2f2f2` is 1.12:1, under 1.15, so a raised surface carries the `--surface-line` hairline (`#e2e2e2`) in light, and dark (0.21 on 0.165, 1.09:1) carries a faint white hairline for the same reason.
   When you add a surface, give it a light and a dark value. Outline buttons are solid: `--surface` under their hairline (white in light), darkened 4% on hover, set by `data-slot` in
   `src/theme.css` like the radius, so the button file stays as published.
4. **User message bubbles** (`--user-bubble`) take the composer's light grey fill on the white card in light and a raised dark chip in dark (nothing is white in dark mode). Assistant messages are unbubbled text. In a dork's message thread your messages are the dark maroon `--sent-bubble` with light text in both themes.
5. **Everything is 6px.** Controls, menus, dialogs, message bubbles, sidebar rows, cards and Chat details all use `--control-radius` (6px,
   `src/theme.css`): the whole `rounded-sm` to `rounded-4xl` scale maps to it (`src/styles.css`), and controls also get it by `data-slot`, so
   the component files stay unmodified. Two exceptions: onboarding's step buttons are pills (they set
   `--control-radius: var(--radius-pill)` on themselves), and the chat composer is the AI Elements prompt input (18px group,
   pill and round buttons), so it sets `--control-radius: 18px` on its wrapper.
   Focus on a control is its border turning the brand blue (`--ring`), with no glow around it. Dialogs and toasts are styled the same way
   (white sheet with an `--app` footer band). Toasts are the raised `--surface` in either theme, bottom right, with the kind (success,
   error, warning) only in the icon's colour.
6. **Nothing heavier than medium (500), and two UI text sizes.** `text-sm` (13px) for the UI, `text-xs` (12px) for secondary text; only the user's bubbles and the agent's replies use `text-message` (14px) (a focused page's one title: an onboarding step, the connect screen,
   the new-worker page, is `text-lg`). The heavier weights are mapped to 500 in `src/theme.css`, and `pnpm test` fails on `font-semibold` or
   heavier in app code.
7. **Loading is the five dorks, never "Loading…".** No inline loading text, no spinner and no skeleton where content goes: whatever
   loads shows the circle of dorks, `DorkLoader` full screen at app start and `PanelLoader` centred in a panel or page (smaller
   `DorkLoader`s for a section's rows or a bar). It fades in after a short wait, so a fast load never flashes it. A busy button keeps
   its label. `node packages/ui/scripts/check-loading.mjs` (run by `pnpm test`) fails on a "Loading…" string in app code.

| Pair (from `contrast.mjs`) | Light | Dark |
|---|---|---|
| surface vs app (the `flat` rows) | 1.12 (hairline) | 1.17 |

## What is in here

- `src/styles.css`: the preset's CSS variables (`:root`, `.dark`, `@theme inline`) plus `@import "./theme.css"`.
- `src/theme.css`: the shadow reset, the app and surface fills, the user-bubble, brand, danger and toast tokens, the near-transparent border
  colour, the 6px control radius. Ours, not part of the preset.
- `scripts/check-ui-rules.mjs` and `scripts/contrast.mjs`: the no-shadows check (run by `pnpm test`) and the contrast numbers (read from the CSS).
- `src/components/ui/*`: registry components installed with the shadcn CLI (run in this directory): the chat building blocks (`trace`,
  `message`, `bubble`, `message-scroller`, `code-block`, `input-group`, ...) and the app components (`sidebar`, `sheet`, `dialog`, `tabs`,
  `select`, `switch`, `field`, `sonner`, `alert`, ...). Only components something imports are kept; add one with the CLI when you need it.
- `src/components/markdown.tsx`: the shadcn docs site's markdown renderer (not in the registry), copied as it is, with its two imports mapped to
  `#hooks/*` and `#ui/*` (see `imports` in `package.json`).
- `src/lib/utils.ts`: the workspace's one `cn` (the `cn` package, which the shadcn CLI also writes into the components). Import it as
  `@dorks/ui/cn`.
- `src/components/logo.tsx`: the agents' and GitHub's svgl logos as light/dark pairs (`LOGOS`), the `Logo` that shows the right one for the
  theme (`<Logo {...LOGOS.github} />`), and the Dorks mark's shape. Import as `@dorks/ui/logo`.

| | |
|---|---|
| Registry style | `base-luma` for the stock components (re-added over the first `base-rhea` install), shadcn CLI 4.23.0 |
| `markdown.tsx` from | `shadcn-ui/ui` commit `8ab27715521cbd4f87ae6886cd989cbb678f6de7` (2026-11-08), `apps/v4/components/markdown.tsx` |

`noUnusedLocals` is off here and in `apps/web`, because some published files import `React` without using it.

## Updating

```sh
# registry components (overwrites; review the diff)
pnpm dlx shadcn@latest add trace message bubble code-block message-scroller input-group -y --overwrite
```

Then run `pnpm typecheck` at the repo root.

Consume with `import { Button } from '@dorks/ui/button'`. An app imports `@dorks/ui/styles.css` after `@import "tailwindcss"` and adds
`@source "../../../packages/ui/src"`.

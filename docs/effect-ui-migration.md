# Effect UI migration

The web app (`apps/web` and `packages/ui`, React 19 + TanStack Router + shadcn on Base UI + Tailwind) is moving to
[Effect UI](https://ui.effect.website/) (`@effect/ui`, the Elm architecture on Effect v4, the successor of Foldkit 0.x) and its
headless kit `@effect/ui-kit`. Not React. The move is incremental: Effect UI components run inside the React app as **islands** and
replace it leaf by leaf, then parent by parent, until the root is Effect UI and React goes.

Effect UI is in public preview. Read `node_modules/@effect/ui/AGENTS.md` (the official agent guide, matching the installed build)
before writing any Effect UI code. This page is the plan and the conventions; the guide
is the API.

## Island boundary

The React shell owns routing and page data while Effect UI leaves are ported. Cross the boundary with schema data and events. Keep callbacks and React children in React. Use the lazy island adapter to keep the runtime out of the first paint. Its initial Appearance island added 96 KB gzip on first use and 192 B gzip to the entry chunk.

Effect UI popups use the browser's top layer. Preserve the positioner's margin because the kit reads it as the viewport gap. Match the existing shared theme and compare the old and new interactions headless before replacing a component.

See the pinned dependency's `node_modules/@effect/ui/AGENTS.md` for its API. See [the adapter](../apps/web/src/effect/island.ts) and [the React host](../apps/web/src/effect/EffectIsland.tsx) for lifecycle and data flow.

## Plan

Each phase is a set of tasks that can run in parallel: one worker per row, owning only the files listed, plus its own island in
`effect/islands.ts` (append-only; rebase on conflicts) and its own folder under `apps/web/src/effect/`. A ported React file keeps its
export name and becomes a thin `lazyIsland` wrapper, so its callers do not change. Every task: same pixels (headless before/after at 2x,
light and dark), same keyboard behaviour, `pnpm --filter @dorks/web typecheck`, `pnpm check`, `pnpm --filter @dorks/ui test`.

### Phase 1: settings leaves (islands, React keeps the data)

Shared first, one task, blocks the rest of phase 1: **kit** — finish `effect/settings/kit.ts` (all of `components/settings/kit.tsx`:
inputs, value/button rows, footer, status, facts, status dot) and `effect/ui/` view functions for `button`, `input`, `switch`,
`EmptyState` (hairline Mount). Owns `effect/settings/kit.ts`, `effect/ui/*`, `effect/icons.ts`.

Then in parallel:

| Task | Owns |
|---|---|
| Your computer | `components/settings/ComputerPage.tsx`, `effect/settings/ComputerPage.ts` |
| Phone (QR as SVG, countdown Subscription) | `components/settings/PhonePage.tsx`, `effect/settings/PhonePage.ts` |
| AI accounts, GitHub | `components/settings/PersonalPages.tsx` (except Appearance), `AntigravitySignIn.tsx`, `effect/settings/PersonalPages.ts` |
| Cloud account, Organization, Move to cloud | `settings/CloudPage.tsx`, `TeamPage.tsx`, `MoveToCloud.tsx`, `effect/settings/{Cloud,Team}*.ts` |
| Server pages (Boat, snapshot, sessions, variables, Sentry, setup) | `settings/OrganizationPages.tsx`, `effect/settings/OrganizationPages.ts` |

### Phase 2: data in Effect, settings as one Effect UI subtree

| Task | Owns |
|---|---|
| `DorksClient` service, Store-to-Stream, Providers for settings/connection/cloud place, Commands for `actions.*` | `apps/web/src/effect/client/` (no change to `packages/client`) |
| `ThemeProvider` (replaces next-themes for Effect UI readers; React keeps next-themes until phase 4) | `effect/theme/` |
| Settings route as one island: `SettingsSidebar` + `$page` in Effect UI, pages read Providers instead of props | `routes/_conn/settings/*`, `components/settings/SettingsSidebar.tsx`, `pages.tsx`, `access.tsx`; deletes the phase 1 islands |
| Primitive gaps: `Splitter` (resizable), hover highlight, toast stack on `ToastProvider` | `effect/ui/Splitter.ts`, `effect/ui/HoverHighlight.ts`, `effect/ui/Toasts.ts` |

### Phase 3: feature areas (each a route-level island)

| Task | Owns |
|---|---|
| Builds (list, page, runs, dialogs) | `components/builds/*`, `routes/_conn/settings/builds.tsx` |
| Plugins and skills | `components/plugins/*`, `components/SkillsTab.tsx`, `routes/_conn/settings/plugins.tsx` |
| Automations | `components/automations/*`, `routes/_conn/settings/automations.tsx` |
| Onboarding, auth, invite | `components/onboarding/*`, `routes/_conn/onboarding.tsx`, `auth.tsx`, `invite.$id.tsx` |
| Chat details panels (Progress, PR, Files, Artifacts, New tab) with `@pierre/diffs`/`@pierre/trees` Mounts | `components/chat-details/*`, `ChatDetails.tsx`, `CrewDetails.tsx`, `ProgressPanel.tsx`, `PullRequestPanel.tsx`, `components/diffs/*` |
| Preview browser and comments (react-grab Mount) | `PreviewBrowser.tsx`, `components/preview/*` |
| React-in-Effect bridge (Mount + `createRoot`) for what has no port yet (lightbox) | `effect/ReactIsland.ts` |

### Phase 4: the chat and the shell

Sequential, after phase 3: the transcript (`ChatBlock`, `Reply`, `SessionChat`, `message-actions`, `VirtualList`), the composer
(`ChatComposer`, `ComposerMenu`, `EnvironmentPicker`, `UsageMenu`, `Combobox` for the / and @ menus), the sidebar and frame
(`AppSidebar`, `AppFrame`, `ChatList` with drag and drop, `Splitter`), then the root: `Router` with `layerHash`,
`BrowserHost.mount` in `main.ts`, React, TanStack Router, Base UI, next-themes and the islands removed, `exactOptionalPropertyTypes`
on for the whole app. `packages/ui`'s React components go when nothing imports them (`apps/mobile` and `apps/site` do not).

## Risks

- **Preview software.** No npm release, no upgrade guide, APIs change between commits (SVG builders landed while this spike ran). Pin one SHA, bump it deliberately in its own PR with a before/after pass, and read the installed guide, not the website.
- **Bundle.** Effect + `@effect/ui` + the kit cost about 96 KB gzip once. Lazy until the root moves; after phase 4 React and React DOM (about 60 KB gz),
  Base UI, TanStack Router, motion, cmdk and sonner leave, which should make it a wash.
- **Gaps.** No splitter, no layout animation library, React-only lightbox; `cmdk`'s ranking. Each has a plan above, none is free.
- **Two type configs** until React is gone (`exactOptionalPropertyTypes`).
- **Behaviour parity is per component.** The kit follows Base UI closely (same data attributes, same aligned select, a similar guard that
  ignores an outside press in the instant the popup opens), but every port needs the keyboard and pointer pass, not only screenshots.
- **Dev only:** one run saw a select stuck in its exit state right after a Vite hot update of the island's modules; it did not reproduce
  in 24 later runs. Reload after editing island code if a popup misbehaves.

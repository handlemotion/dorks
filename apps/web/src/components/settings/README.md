# Settings kit

Settings, Builds and every page like them are built from this kit (`@handlemotion/settingskit` patterns) and nothing else. A page
composes a centered island column (`SettingsPageShell`), titled or untitled sections (`SettingsSection`), rounded `12px` island cards
(`SettingsGroup`), and semantic rows. All visual styling lives in `kit.tsx` and `kit/`; pages never restyle controls in place.

See `.claude/skills/settingskit/SKILL.md` for the full SettingsKit UX and implementation guide.

## Components

- **`SettingsPageShell`**: Calm single-column settings canvas (`max-w-[540px]`) over `bg-app` (light) / `bg-background` (dark) so
  `12px` island cards cleanly separate in both themes.
- **`SettingsProfileRow`** (`kit/profile.tsx`): Prominent user or organization identity row with a large left profile picture (`48px`
  by default, `40px` in `size="compact"` for team member lists). Clicking the avatar uploads or manages the photo directly when
  `onUpload` is passed.
- **`SettingsActionRow`**: `56px` rich row with a `34×34` `SettingsIconBadge` (or `faviconUrl` via `SettingsServiceFavicon`), inline
  `6px` `StatusDot` beside the title, one-line subtitle, and a calm `SettingsButton` and/or 3-dot `SettingsRowMenu`.
- **`SettingsValueRow`**: Label + muted value with an optional `Edit` button opening a focused `SettingsDialog` (avoid raw inline
  inputs in main preference islands).
- **`SettingsSelectRow` / `SettingsThemeRow`**: Quiet inline select (transparent at rest, tinted fill on hover/open, chevron grabber).
  Only visual-mode selects like `SettingsThemeRow` (`System` / `Dark` / `Light`) carry option icons.
- **`SettingsToggleRow`**: Crisp `34×20` toggle switch that applies immediately on change.
- **`SettingsRowMenu`**: 3-dot overflow menu (`EllipsisIcon`) where every menu item carries a leading `14px` outlined icon and
  destructive items sit last after a separator.
- **`SettingsAddRow` / `SettingsAddPicker`**: Dashed-badge add row at the bottom of collection islands.
- **Specialized controls (`kit/`)**: `kit/fields.tsx` (script/notes editors), `kit/plan.tsx` (billing cards), `kit/meter.tsx`,
  `kit/feature.tsx`, `kit/empty.tsx`, `kit/dialog.tsx`, `kit/picture.tsx`.

## Rules

**Island-vs-canvas contrast.** Islands (`SettingsGroup`) are `12px`-rounded solid cards (`bg-surface` in light, raised dark
`oklch(0.255 0 0)` in dark) with subtle hairline borders and no drop shadows. Never place a card on a matching background.

**Identity & member rows.** Use `SettingsProfileRow` with a big profile picture on the left (`48px` for the top untitled account or
organization card, `40px` compact for team members). Never squeeze a tiny inline avatar inside a text label.

**Icons & favicons.** Put service/provider icons inside `SettingsIconBadge` (`34×34`, `8px` radius). Use official marks from
`@dorks/ui/logo` (`LOGOS`) or `faviconUrl` (`SettingsServiceFavicon`, `18×18` inside `IconBadge`) for web services like Boat or vault
logins. Use filled icons for grey row islands when available; keep utility and menu action icons outlined.

**Explicit edits, instant preferences.** `SettingsToggleRow`, `SettingsSelectRow`, and `SettingsThemeRow` apply at once. Editable
identity fields (`Name`, `Custom snapshot`, `Organization name`) use `SettingsValueRow` + `Edit` opening a `SettingsDialog` instead
of raw inline inputs. Pages with long-form editors (`Models` guide, `Builds`) save from the bottom-right `SettingsSaveBar` toast.

**Buttons & menus.** Row buttons use `SettingsButton` (soft tinted fill by default, prominent for primary, red `variant="danger"`
only for sign out, leave, delete, or disconnect). Use `SettingsRowMenu` whenever a row has 3+ actions or an Edit + Delete pair.

**Empty states.** Use `SettingsEmptyState` for an empty page or standalone section.

**Say less.** Sentence case everywhere, one-line subtitles, middle-dot metadata (` · `), and specific action verbs.

## Enforcement

- **`pnpm check`** (`vite.config.ts`): In `components/settings/**` and `components/builds/**`, `shadcn/no-restyle` and
  `shadcn/no-arbitrary-values` are errors (`kit.tsx`, `kit/`, and `SettingsSidebar.tsx` are exempt).
- **`pnpm test`** runs `apps/web/scripts/check-settings-kit.mjs`.
- `packages/ui/scripts/check-ui-rules.mjs` enforces app-wide rules (no shadows, no font weight over medium).

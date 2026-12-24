---
name: settingskit
description: Build opinionated island-and-row settings pages with @handlemotion/settingskit. Use when designing or implementing any settings UI, wiring a host app's own dropdowns/toasts/controls into SettingsKit, choosing how to group settings into pages/tabs and islands, or picking the right row kind.
---

# SettingsKit UX & Implementation Guide

Build calm, scannable, island-and-row settings pages using `@handlemotion/settingskit`.

## 1. Setup & Wiring Host App Components

Import the stylesheet once at your app entry point:

```tsx
import '@handlemotion/settingskit/styles.css';
```

- **When the host app already has its own UI components or toast system**: Wrap your settings tree in `<SettingsKitProvider components={...} toast={...}>` so SettingsKit uses the host app's own dropdowns (`Menu`), selects (`Select`), dialogs (`Dialog`, `ConfirmDialog`), buttons (`Button`), switches (`Switch`), inputs (`Input`), and toasts (`toast`). Call `useSettingsNotify()` inside settings views so notifications automatically route to the host app's toast system. When `toast` is wired, `<SettingsToaster />` becomes a no-op so you never mount duplicate toasters.
- **When nothing is wired (standalone or partial override)**: Any component or toast omitted from `<SettingsKitProvider>` automatically falls back to SettingsKit's built-in UI and `<SettingsToaster />` / `notify`.
- **Theming**: Light and dark mode follow `prefers-color-scheme` and `[data-theme="light" | "dark"]`. Pair `useTheme()` with `<ThemeRow />` to let users choose `system | dark | light`.

## 2. Choose Your API: Components vs Schema

- **React Components (default)**: Use `<SettingsPage>`, `<SettingsIsland>`, and semantic row components (`ToggleRow`, `SelectRow`, `ValueRow`, `ActionRow`, `ProfileRow`, `LinkRow`, `InputRow`) whenever rows trigger async API calls, open dialogs, show live errors, or render custom icons/menus. `<SettingsIsland>` inserts hairline dividers between rows automatically—never add `<RowDivider />` by hand inside an island.
- **Declarative Schema (`<SettingsRenderer />`)**: Use when generating a settings page from JSON/config, prototyping rapidly, or driving simple preferences from a flat `values` record and `onChange(id, value)` / `onAction(actionId, rowId)` handlers.

## 3. Page, Navigation & Surface Architecture

Keep settings inside a single calm, centered column (`SettingsPage`, `450px` max width standalone, or up to `520px` when embedded inside an app shell).

- **Island-vs-canvas contrast**: Islands (`<SettingsIsland>`) must visually separate from the page canvas in **both** light and dark modes (e.g., `#ffffff` islands on `#f1f1f3` canvas in light; `#252526` raised islands on `#121213` canvas in dark, with a `0.75px` hairline border and `12px` border radius). Never place a card on a matching background where borders vanish.
- **Sticky tabs on top, no hero header (2–5 domains, no sidebar)**: Keep sticky pill tabs anchored directly at the top of the page; place user identity inside the General tab rather than above the tabs.
- **1–3 islands total (≤ 12 rows)**: Do **not** add tabs. Render islands directly inside `<SettingsPage>`.
- **4+ islands or 2–5 distinct domains**: Split into **2–5 sticky pill tabs** via `<SettingsPage tabs={[...]}>`. Never render 1 tab; never exceed 5–6 tabs.
- **6+ distinct domains inside a larger desktop/web app (with sidebar)**: Use a settings sidebar with grouped page links (`Personal`, `Workspace`) and render each page as the same centered single-column stack of `<SettingsIsland>` cards (`max-width: 520px`). Keep the exact same row heights, `12px` card radius, `IconBadge`, `StatusDot`, `ProfileRow`, and controls.
- **Name tabs and pages with short nouns**: `General`, `Account`, `Connections`, `Vault`, `Billing`. Never append "Settings" (`General`, not `General Settings`).
- **Default tab/page**: Put the user's most-visited surface first (usually `General`).

## 4. Grouping Settings into Islands

An island (`<SettingsIsland>`) is one rounded card (`12px` radius) representing a single mental model.

- **Target 2–6 rows per island.** A 1-row island is fine for a standalone entity (signed-in profile header, single primary integration like a password manager or sandbox provider, or an isolated danger action). If an island exceeds ~7 rows, split it into two focused islands.
- **Top-to-bottom island order on a page**:
  1. **Identity / Profile header** (untitled `<SettingsIsland>` containing a single `<ProfileRow />` with a large left profile picture).
  2. **Core setup & integrations** (OAuth connections, API keys, devices).
  3. **Domain preferences** (grouped by feature: e.g. `Voice`, `Notifications`, `Appearance`).
  4. **Account details** (`Name`, `Email`, `Theme`).
  5. **Danger zone** (always last; never mix destructive account deletion with normal toggles).
- **Section titles**: Short, sentence-case noun phrases (`Password manager`, `Voice`, `Account`). Omit the title when the card is self-evident (such as the top `ProfileRow`).
- **Header actions (`action={<SectionAction>...</SectionAction>}`)**: Use only for collection islands that let users add items (e.g. `+ Add device`, `+ Add webhook`) or show a subtle count.
- **Footers (`footer="..."`)**: Use sparingly for a 1-sentence explanation that applies to the whole island (e.g. billing cadence or data retention scope).

## 5. Choosing the Right Row Kind

| Setting / Intent | Component | UX Pattern & Rules |
| --- | --- | --- |
| Signed-in user or organization identity | `ProfileRow` | `72px` row with a **large `48px` profile picture on the left** (`avatarShape="circle"` for people, `"rounded"` for orgs), `15px` medium name + muted subtitle, optional `onAvatarClick` to change/upload photo directly from the avatar, and `Sign out` (`variant="danger"`) or `Edit` on the right. |
| Team member or secondary user list | `ProfileRow` (`size="compact"`) | `60px` row with a **`40px` profile picture on the left**, name + optional `badge` (`Owner`/`Admin`), email subtitle, and `RowMenu` or role menu on the right. Never squeeze a tiny `16px` avatar inline inside a text label. |
| On/off preference with immediate effect | `ToggleRow` | Auto-save immediately on toggle. Never pair with a Save button. |
| 2–7 mutually exclusive options | `SelectRow` | Use quiet `InlineSelect` on the right (transparent at rest, tinted pill on hover/open, chevron grabber). Avoid heavy wide boxed inputs for selects. Options do **not** require icons unless each option is a distinct visual mode (like Theme). |
| App color scheme (`System`/`Dark`/`Light`) | `ThemeRow` | Pair with `useTheme()`. Includes visual mode icons (`System`, `Dark`, `Light`). Place in `Account` or `Preferences` island. |
| Identity or editable scalar (`Name`, `Email`, `Workspace URL`) | `ValueRow` | Show current value muted + `Edit` button that opens `SettingsDialog`. Avoid raw inline inputs in main islands so users don't accidentally edit while scrolling. |
| External service, OAuth provider, API key, vault item, or device | `ActionRow` | `56px` rich row with `34×34` `IconBadge` (`8px` radius, subtle tinted fill) or `faviconUrl`, inline `6px` `StatusDot` beside the title, 1-line subtitle, and a single primary `Button` (`Connect`, `Disconnect`, `Manage`) or `RowMenu` when 3+ actions exist. |
| Sub-view, docs, or legal page | `LinkRow` | Whole row is clickable; shows right chevron (internal) or external-link icon (`external`). |
| Compact inline input (mostly inside dialogs or forms) | `InputRow` | Use inside `SettingsDialog` or dedicated form cards; avoid in main preference islands. |
| Empty, loading, or failed collection island | `SettingsIsland` props | Pass `loading`, `error`, or `empty={<EmptyState ... />}` directly to `SettingsIsland`. |

## 6. Interaction, Menus, Save & Feedback Patterns

- **3-dot overflow menus (`RowMenu`) need icons**: Every item in a 3-dot overflow menu **must** include a leading outlined/line icon (`14px`, e.g. `Pencil`, `Copy`, `RefreshCw`, `Trash2`). Place destructive items last after a `{ type: 'separator' }` with `tone: 'danger'`. Never stack multiple buttons in one row when 3+ actions exist (or Edit + Delete icon pairs)—use `RowMenu`.
- **Selects (`SelectRow` / `InlineSelect`) do not always need icons**: Keep standard value lists (`Model`, `Voice`, `Timeout`) text-only. Only add option icons when each choice represents a clear visual mode (such as `System`, `Dark`, `Light` in `ThemeSelect`).
- **Auto-save preferences**: `ToggleRow`, `SelectRow`, and `ThemeRow` apply immediately. Stay silent on success (the control itself is the feedback); call `toast.error('Could not save setting')` only if persistence fails and roll back the UI state.
- **Explicit dialogs for edits & secrets**: Clicking `Edit` on a `ValueRow` or `Connect`/`Manage` on an `ActionRow` opens `<SettingsDialog>` with a single focused form, `Cancel` + `Save` (`variant="primary"`) buttons, inline validation error if needed, and `toast.success(...)` on completion.
- **Confirm destructive actions**: Removing a device, revoking a key, or deleting a workspace must either use `<ConfirmDialog variant="danger">` or an undoable toast (`toast.success('Device removed', { action: { label: 'Undo', onClick } })`).

## 7. Icons & Provider Logos

Never hand-roll or hand-draw `<svg>` icons for settings UI or providers.

- **Icon weight hierarchy**: Use filled icons for `IconBadge` (grey row islands), top sticky tabs, and toast status badges when your icon set supports them (`@central-icons-react/round-filled-radius-2-stroke-2` or filled variants); keep utility, directional, and menu action icons (chevrons, plus, check, copy, pencil, trash, refresh, external link, ellipsis) outlined/line.
- **Off-black tab icons**: Sticky tab icons use `--sk-tab-icon` (inactive) and `--sk-tab-icon-active` (selected/hover), not pure black or washed-out muted gray.
- **UI & settings icons**: Import from an established icon library such as `lucide-react` (bundled default) or Central Icons.
- **Provider & brand icons**: Pull official marks from `@ridemountainpig/svgl-react` (picking light/dark variants when available) or pass `faviconUrl="https://..."` on `<ActionRow />` so `<ServiceFavicon />` renders an `18×18` favicon inside the `34×34` `IconBadge` rather than a full-bleed `34×34` tile.
- **No inline `<svg>` paths**: If a provider has no `svgl` component, fall back to `faviconUrl` rather than drawing a logo by hand.

## 8. Copy & Micro-Typography Hygiene

- **Sentence case** everywhere (`Thinking depth`, `Silence timeout`, `Password manager`).
- **Weight discipline**: Regular (`400`) for body/labels/buttons, Medium (`500`) for dialog titles, profile names, and toast titles—never bold/semibold (`600+`).
- **One-line subtitles**: Row descriptions truncate to one line—keep them under ~55 characters.
- **Metadata formatting**: Join compact facts with a middle dot (` · `), e.g. `macOS · Built-in Speakers · Active now`.
- **Action verbs**: Use specific verbs (`Connect`, `Disconnect`, `Manage`, `Edit`, `Sign out`) instead of generic `Click here` or `Submit`.

See [references/patterns.md](references/patterns.md) for copy-paste examples of the Component API, Declarative Schema API, large-avatar `ProfileRow`, `RowMenu`, and `<SettingsKitProvider>` host-app wiring.

# Settings kit

Settings, Builds and every page like them are built from this kit and nothing else. A page composes sections, groups and rows; the
look lives in `kit.tsx` and `kit/`, the only files allowed to style a `@dorks/ui` control. When a page needs something the kit lacks,
add it to the kit (and to this file), then use it. Never style it in place.

The shared [kit](kit.tsx) exports the rows, sections and groups. A choice among a few values is a `SettingsSelectRow` (a select) or, inside a group of read-only values, a quiet `SettingsMenuRow` (the value and a chevron, opening a menu). [Fields](kit/fields.tsx) has the in-place editors: a script (mono) and notes (`SettingsTextEditor`). [Specialized controls](kit/) cover use cases such as
plan cards, pictures and dialogs.

## Rules

**Saving.** Each section registers its typed values with `useSettingsForm` (dirty, valid, save, reset). While anything is unsaved,
the app's own toast (Sonner) says *Unsaved changes* in the bottom-right corner, with Discard and Save. Enter in an input saves too.
Switches and selects apply at once.
- Not: a Save above a section, in the page header, beside an input or in a footer under a group.
- Not: a bespoke bar, panel or restyled toast. Call `toast()` the way `SettingsSaveBar` does.

**Title rows hold words.** A section's title row has its title, an optional count and an optional one-line description.
- Not: a button, select or link in the title row, or floating over the top of the group. The type has no `actions` prop.

**Actions are rows.** A list ends with a `SettingsAddRow` (*Add a variable*, *Invite someone*, *Enter an invitation code*) that opens a
`SettingsDialog`. An action on the whole group is a `SettingsButtonRow` (*Sign out all*, *Manage billing*, *Rebuild now*). Two
buttons in one row's control are fine when they answer the row (*Decline*, *Join*). A choice that changes one button sits beside that
button (Billing's Monthly / Yearly in the Teams card).
- Not: a textarea of names (logins, emails, one per line). A list is rows, each with Remove, ending with an add row.

**Buttons.** A row's button is outlined. Use solid (default) for the one thing a row is for (*Connect*, *Upgrade*). Use red
(destructive) only for what loses the account, the workspace or the data (sign out, leave, delete, disconnect production), as the
last row of its group.
- Not: a text-only (ghost or link) button. Ghost is only for icon-only buttons (a row's menu, a trash can).
- Not: red for removing one row of a list (a device, a variable, an invitation). Those are outlined.

**No section for one row.** A single action goes at the end of the group it belongs to: sign out with the account's profile, leave and
delete with the organization, disconnect with the copy it deletes. When a whole page is one action (signed out, not on the plan),
the page uses `SettingsEmptyState` with that action.

**Empty states.** Use `SettingsEmptyState` for an empty page or standalone section. Place the tall card directly below the title or toolbar and let it fill the available body. Center the face (the grey dork ball, its expression fitting the state: `asleep` for nothing yet, `sad` for errors, `curious` for an empty search, `calm` for a step that is the reader's), message, and available actions inside the card. In an already bounded panel, editor, log or dialog, use the shared `EmptyState` directly.
- Floating page state → `<SettingsEmptyState face="calm" title="Not signed in to Dorks Cloud">…</SettingsEmptyState>`.

**Say less.** Use a description only when the row cannot be read without one. A state (*Signed in as octocat*, *Not set*) is fine;
a sentence explaining a simple action (sign out) is not.

**Only what works here, only what helps.** Leave out a control the server ignores where the app is (an org Dorks runs in the cloud
sets its own sleep), rather than show one that does nothing.
- Not: rows that only print a terminal command, or a list that repeats the sidebar (the org switcher).
- Not: a table of contents.

## Enforcement

- **Types.** `SettingsSection` has no `actions`. `SettingsButtonRow` has no ghost variant.
- **`pnpm check`** (`vite.config.ts`). In `components/settings/**` and `components/builds/**`, `shadcn/no-restyle` (a page may set
  layout on a `@dorks/ui` control, never its look) and `shadcn/no-arbitrary-values` (theme scale only) are errors. `kit.tsx`, `kit/`
  and the sidebar's chrome are exempt.
- **`pnpm test`** runs `apps/web/scripts/check-settings-kit.mjs`. It fails on text-only buttons, hand-made floating bars or toasts,
  controls in a settings page's header, sections holding one row, and bare empty states on settings pages. A line with `settings-kit: allow` and its reason is skipped.
- `packages/ui/scripts/check-ui-rules.mjs` covers the app-wide rules (no shadows, no weight over medium).
- Look at the page headless (Playwright) in light and dark before calling it done (`DESIGN.md`, "How to check your work").

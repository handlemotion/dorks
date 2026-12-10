---
name: Dorks
description: A quiet workspace for cloud coding agents.
---

# Dorks design

Keep the agent's work in the foreground. Use solid fill and spacing to separate surfaces, with a continuous divider where a pane owns a distinct scroll area. The app is solid, flat and quiet, and nested: the frame behind the sidebar, panels and thread is the off white in light (the dark base in dark), and a page, a dork's thread and its details are each a card on it, solid white in light and a raised dark in dark (never white in dark), with a hairline border and one soft shadow. Hairline separators and quiet chips. Only a dim scrim behind a modal is see-through, because the dimming is its job. Avoid enclosing sections in cards. Use the [app theme](packages/ui/src/theme.css) and [shared UI kit](packages/ui/README.md) for color, type and control sizing.

## Layout

- The sidebar and Chat details keep their widths when space permits. The transcript absorbs the resize. Chat details runs flush to the edge of the window and disappears when space is too narrow.
- Align the composer and title at the same edge. Inset the transcript so it reads as the content between them. Keep headers to one line, and show actions where the user is already looking.
- Tabs behave like browser tabs. Focusing an already-open item selects its tab. Closing the selected tab selects its neighbor. Open tabs and selection belong to the worker. A PR has a stable tab by URL, with related stacked PRs sharing a tab.
- The sidebar's peek, picker and drawers should preserve the current reading position. Every surface is solid, never glass: no backdrop blur, translucent fill, gradient wash, wallpaper or native vibrancy, in the app and in the macOS window.
- The iPhone app is the one exception, because iOS draws its own chrome that way: no filled bars, and its controls float as Liquid Glass circles and pills (a blur material before iOS 26) over content that scrolls under them and fades at the edge. Its pages and lists stay solid ([the iPhone app](docs/mobile.md)).

## Components and states

- Compose settings pages from the [settings kit](apps/web/src/components/settings/README.md). Extend its shared parts when a new kind of control is needed.
- Type is regular and medium, never bold or semibold, at modest sizes; hierarchy comes from size, colour and spacing. A page needs no title the sidebar already gives it, and an empty state at most one short line. A name stands alone: its face shows the state, so no "Awake" or "Working" under it; only what the face cannot say (needs you, failed) is written.
- Use `EmptyState` for a surface with no content. Pick a Hairline figure that represents what will go there. Keep the title brief and include actions only when the user can take them there.
- Use `openContextMenu` for a context menu. It adapts to the native menu on desktop. Keep ordinary chrome unselectable and mark content people may need to copy.
- Preserve the thread's reading order. Fold agent activity behind the work checkpoint. Keep the answer or last substantive assistant text and visible Stop or error notices below it. Result cards and requests awaiting the owner stay accessible.
- Progress is a list of steps with one selected detail. Artifacts opens a preview or image in place and returns to the grid. Commenting attaches to the selected content, keeping it in view. Use the existing resizer, lightbox and preview tooling.

## Motion and review

Keep selection immediate. Let a brief hover transition indicate a target without moving surrounding content. Honor reduced motion and pause ambient loops while the window is inactive. Compare layout and focus with the surrounding app in light and dark. Use headless Chromium and measure alignment from the DOM. The mock app's `/#/dev/chat?dork=preview` populates Chat details for review.

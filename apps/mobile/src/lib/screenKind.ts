import type { DorkMode } from "@dorks/shared";

/**
 * The desktop's one rule for what a thread is (apps/web/src/lib/screenKind.ts): a dork is a top-level nerd you text, everything else
 * is a worker (a coding session). A dork gets the messaging chrome: its face in the list and the header, its colour on Send.
 */
export const isDork = (view: { mode?: DorkMode | null; parentId?: string | null }) => view.mode === "nerd" && !view.parentId;

/** The seed its face is drawn from: the one New dork picked, else its id. */
export const faceSeedOf = (dork: { id: string; faceSeed?: string }) => dork.faceSeed ?? dork.id;

type Ranked = { id: string; mode?: DorkMode | null; parentId?: string | null; createdAt: number; lastActivityAt: number; archived?: boolean; primary?: boolean };

/**
 * The member's primary dork (docs/research/dork-product-model-2026.md, "Primary dork"): the one the server marks, else the oldest live
 * top-level dork. Mirrors `primaryDork` in @dorks/shared, which replaces this once the primary-dork PR lands.
 */
export function primaryDorkOf<T extends Ranked>(dorks: readonly T[] | undefined): T | undefined {
  const live = (dorks ?? []).filter((d) => isDork(d) && !d.archived);
  return live.find((d) => d.primary) ?? live.reduce<T | undefined>((oldest, d) => (!oldest || d.createdAt < oldest.createdAt ? d : oldest), undefined);
}

/**
 * The home pager's pages: live dorks only, the primary first, then the rest in the order they were made. The order is stable (activity
 * does not move a page), so a swipe always lands where it did last time.
 */
export function dorkPagesOf<T extends Ranked>(dorks: readonly T[] | undefined): T[] {
  const primary = primaryDorkOf(dorks);
  const rest = (dorks ?? []).filter((d) => isDork(d) && !d.archived && d !== primary).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  return primary ? [primary, ...rest] : rest;
}

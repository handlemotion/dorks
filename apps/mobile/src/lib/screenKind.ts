import type { DorkMode } from "@dorks/shared";

/**
 * The desktop's one rule for what a thread is (apps/web/src/lib/screenKind.ts): a dork is a top-level nerd you text, everything else
 * is a worker (a coding session). A dork gets the messaging chrome: its face in the list and the header, its colour on Send.
 */
export const isDork = (view: { mode?: DorkMode | null; parentId?: string | null }) => view.mode === "nerd" && !view.parentId;

/** The seed its face is drawn from: the one New dork picked, else its id. */
export const faceSeedOf = (dork: { id: string; faceSeed?: string }) => dork.faceSeed ?? dork.id;

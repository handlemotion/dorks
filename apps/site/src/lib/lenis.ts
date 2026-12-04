import Lenis from "lenis";

type ScrollListener = (scroll: number) => void;

/**
 * The page's one Lenis, kept on `window`: the layout's script and each React island bundle their own copy of this module, and a
 * second instance would smooth the same scroll twice and ignore the other's `stop()`.
 */
type Shared = { instance: Lenis | null };
const KEY = "__dorksLenis";
const shared = (): Shared | undefined => (window as unknown as Record<string, Shared | undefined>)[KEY];

export function getLenis(): Lenis | null {
  if (typeof window === "undefined") return null;
  const known = shared();
  if (known) return known.instance;
  const state: Shared = { instance: null };
  (window as unknown as Record<string, Shared | undefined>)[KEY] = state;

  const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (prefersReducedMotion) return null;

  state.instance = new Lenis({
    autoRaf: true,
    lerp: 0.1,
    // In-page links (the header's Why and Pricing) glide to their section. Lenis stops it at html's scroll-padding-top
    // (global.css), below the fixed header, as the browser does without Lenis.
    anchors: true,
  });

  window.addEventListener("pagehide", () => {
    state.instance?.destroy();
    (window as unknown as Record<string, Shared | undefined>)[KEY] = undefined;
  });

  return state.instance;
}

export function subscribeLenisScroll(listener: ScrollListener): () => void {
  const lenis = getLenis();
  if (!lenis) return () => {};
  listener(lenis.scroll);
  return lenis.on("scroll", ({ scroll }) => listener(scroll));
}

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { getLenis } from "#/lib/lenis";
import { AppReplica } from "./AppReplica";
import { ALL, APP, CHAPTERS, type Focus, type Scene, type Shot } from "./scene";
import "./walkthrough.css";

// The landing page's guided walk: one replica of the app pinned to the screen while the page scrolls past it. Each chapter of
// CHAPTERS takes one screen of scroll; on entering one, its beats play on the app. The window is one whole object on the stage:
// each beat moves it, larger or smaller, so the one or two things the beat is about land in the middle of the free space beside the
// chapter list. Scrolling back shows a chapter's end state rather than replaying it.

const N = CHAPTERS.length;

const prefersReducedMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
/** Below this width the copy sits above the app instead of beside it. */
const WIDE = 1024;
/** Margin around what a shot frames, and the smallest region it frames, in app pixels. */
const PAD = 28;
const MIN = { w: 460, h: 300 };

/** The region of the app a shot frames: a fixed region, or the union of the elements its selector matches, measured where they are now. */
function measure(shot: Shot, root: HTMLElement | null | undefined): Focus {
  if (typeof shot !== "string") return shot;
  if (!root) return ALL;
  const rr = root.getBoundingClientRect();
  const k = rr.width / APP.width || 1;
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (const el of root.querySelectorAll(shot)) {
    const r = el.getBoundingClientRect();
    if (r.height < 2 || r.width < 2) continue;
    x0 = Math.min(x0, (r.left - rr.left) / k);
    y0 = Math.min(y0, (r.top - rr.top) / k);
    x1 = Math.max(x1, (r.right - rr.left) / k);
    y1 = Math.max(y1, (r.bottom - rr.top) / k);
  }
  if (x0 === Infinity) return ALL;
  const w = Math.max(MIN.w, x1 - x0 + 2 * PAD);
  const h = Math.max(MIN.h, y1 - y0 + 2 * PAD);
  return { x: (x0 + x1) / 2 - w / 2, y: (y0 + y1) / 2 - h / 2, w, h };
}

function useScene() {
  const [scene, setScene] = useState<Scene>({ ch: -1, beat: 0 });
  const ref = useRef(scene);
  ref.current = scene;
  const go = useCallback((ch: number) => {
    const cur = ref.current;
    if (ch === cur.ch) return;
    const last = ch >= 0 ? CHAPTERS[ch]!.beats.length : 0;
    // Forward plays the chapter from its first beat; backward (or reduced motion) lands on its last.
    setScene({ ch, beat: ch < cur.ch || prefersReducedMotion() ? last : 0 });
  }, []);
  useEffect(() => {
    if (scene.ch < 0) return;
    const beats = CHAPTERS[scene.ch]!.beats;
    if (scene.beat >= beats.length) return;
    const t = setTimeout(() => setScene((s) => (s.ch === scene.ch ? { ch: s.ch, beat: s.beat + 1 } : s)), beats[scene.beat]);
    return () => clearTimeout(t);
  }, [scene]);
  return [scene, go] as const;
}

type Area = { x: number; y: number; w: number; h: number };

/** Air the window keeps from the copy and the header, which it never slides under. */
const GAP = 28;

/**
 * Where the window goes to show `f` in `area` (the screen beside or under the copy). The window is one whole object: its top-left
 * corner stays in the area, so it is never cut by the copy or the header, and it may run off the screen's right and bottom edges.
 * It is scaled so `f` fills most of the area (never smaller than the whole window fitting it, nor larger than `max`, nor so large
 * that `f` leaves the screen) and moved so `f` sits as near the area's middle as that allows.
 */
function place(f: Focus, a: Area, max: number, wide: boolean) {
  const fit = Math.min((a.w - 2 * GAP) / APP.width, (a.h - 2 * GAP) / APP.height);
  const whole = f === ALL;
  // On narrow screens nothing sits beside the window, so it may also run off the left edge.
  const visible = Math.min(wide ? (a.w - 2 * GAP) / (f.x + f.w) : Infinity, (a.h - 2 * GAP) / (f.y + f.h));
  const scale = whole ? fit : Math.max(fit, Math.min((a.w * 0.8) / f.w, (a.h * 0.78) / f.h, max, visible));
  const axis = (start: number, size: number, span: number, centre: number, pinned = true) => {
    const s = span * scale;
    // A window that fits this way is centred on it, so it only travels where it has to.
    if (whole || s <= size - 2 * GAP) return start + (size - s) / 2;
    const at = start + size / 2 - centre * scale;
    if (!pinned) return Math.min(start + size * 0.12, Math.max(start + size * 0.88 - s, at));
    const far = Math.max(start + size - s - GAP, start + size * 0.4);
    return Math.min(far, Math.max(start + GAP, at));
  };
  return { scale, x: axis(a.x, a.w, APP.width, f.x + f.w / 2, wide), y: axis(a.y, a.h, APP.height, f.y + f.h / 2) };
}

/** `end`: what the last chapter offers under its words (the page's download button). */
export function Walkthrough({ end }: { end?: ReactNode }) {
  const [scene, go] = useScene();
  const track = useRef<HTMLDivElement>(null);
  const view = useRef<HTMLDivElement>(null);
  const copyRef = useRef<HTMLDivElement>(null);
  const [area, setArea] = useState<Area & { wide: boolean }>({ x: 0, y: 0, w: 0, h: 0, wide: true });

  useLayoutEffect(() => {
    const el = view.current;
    const copy = copyRef.current;
    if (!el || !copy) return;
    const size = () => {
      const wide = window.innerWidth >= WIDE;
      const W = el.clientWidth;
      const H = el.clientHeight;
      // Wide: the space right of the chapter list, under the page header. Compact: the space under the copy.
      if (wide) setArea({ x: copy.offsetWidth, y: 64, w: W - copy.offsetWidth, h: H - 64, wide });
      else setArea({ x: 0, y: copy.offsetHeight, w: W, h: H - copy.offsetHeight, wide });
    };
    size();
    const ro = new ResizeObserver(size);
    ro.observe(el);
    ro.observe(copy);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const onScroll = () => {
      const el = track.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const span = r.height - window.innerHeight;
      const p = -r.top / span;
      if (r.top > window.innerHeight * 0.35) return go(-1);
      go(Math.max(0, Math.min(N - 1, Math.floor(p * N))));
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [go]);

  const jump = (i: number) => {
    const el = track.current;
    if (!el) return;
    const top = el.getBoundingClientRect().top + window.scrollY;
    const y = top + ((i + 0.5) / N) * (el.offsetHeight - window.innerHeight);
    const lenis = getLenis();
    if (lenis) lenis.scrollTo(y, { duration: 1.1 });
    else window.scrollTo({ top: y, behavior: "smooth" });
  };

  const ch = Math.max(0, scene.ch);
  const chapter = CHAPTERS[ch]!;
  const shot: Shot = scene.ch < 0 ? ALL : chapter.shots[Math.min(scene.beat, chapter.shots.length - 1)]!;

  // Measured once the beat's changes land, and again once they have finished opening, so the window settles on where they end up.
  const [focus, setFocus] = useState<Focus>(ALL);
  useEffect(() => {
    const root = () => view.current?.querySelector<HTMLElement>(".wt-app");
    const raf = requestAnimationFrame(() => setFocus(measure(shot, root())));
    const t = setTimeout(() => setFocus(measure(shot, root())), 700);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(t);
    };
  }, [shot, area.w, area.h]);

  const cam = area.w ? place(shot === ALL ? ALL : focus, area, area.wide ? 1.15 : 0.8, area.wide) : { scale: 0.5, x: 0, y: 0 };

  return (
    <section ref={track} className="wt-track" style={{ height: N * 100 + "svh" }} aria-label="A walk through one chat in Dorks">
      <div className="wt-sticky">
        <div ref={view} className="wt-view">
          <div className="wt-camera" style={{ width: APP.width, height: APP.height, transform: "translate(" + cam.x + "px, " + cam.y + "px) scale(" + cam.scale + ")" }}>
            <AppReplica s={scene} />
          </div>
        </div>
        <div ref={copyRef} className="wt-copy">
          <ol className="wt-chapters">
            {CHAPTERS.map((c, i) => (
              <li key={c.id} data-on={i === ch || undefined} data-done={i < ch || undefined}>
                <button type="button" onClick={() => jump(i)} className="wt-chapter-title">
                  <span className="wt-chapter-n">{String(i + 1).padStart(2, "0")}</span>
                  {c.title}
                </button>
                <div className="wt-chapter-body">
                  <div>
                    <p>{c.body}</p>
                    {c.id === "end" ? end : null}
                  </div>
                </div>
              </li>
            ))}
          </ol>
          <div className="wt-copy-compact" aria-live="polite">
            <span className="wt-chapter-n">
              {String(ch + 1).padStart(2, "0")} / {String(N).padStart(2, "0")}
            </span>
            <p className="wt-compact-title">{chapter.title}</p>
            <p className="wt-compact-body">{chapter.body}</p>
            {chapter.id === "end" ? end : null}
          </div>
        </div>
      </div>
    </section>
  );
}

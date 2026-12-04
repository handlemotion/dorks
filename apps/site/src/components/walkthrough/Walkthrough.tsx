import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { getLenis } from "#/lib/lenis";
import { AppReplica } from "./AppReplica";
import { ALL, APP, CHAPTERS, type Focus, type Scene, type Shot } from "./scene";
import "./walkthrough.css";

// The landing page's guided walk: one replica of the app pinned to the screen while the page scrolls past it. Each chapter of
// CHAPTERS takes one screen of scroll; on entering one, the camera frames its part of the app and its beats play, so every section
// explains one thing the app does, shown on the app itself. Scrolling back shows a chapter's end state rather than replaying it.
// On wide screens the copy alternates sides, and the app is framed in the other side: the window stays whole and solid, cut only by
// the edge of its own half, and the camera pans and zooms across it to the one or two things each beat is about.

const N = CHAPTERS.length;

const prefersReducedMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
/** Below this width the copy sits above the app instead of beside it. */
const WIDE = 1024;
/** Margin around what a shot frames, and the smallest region it frames, in app pixels. */
const PAD = 28;
const MIN = { w: 420, h: 260 };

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

/** Air the camera may leave past the window's edge. */
const EDGE = 32;

/**
 * The transform that frames `f` in a box of `w` × `h`, the app never scaled past `max`. The window then covers the box: it may
 * leave EDGE of air past its own edge, never more, so a focus near a corner doesn't float the window in white.
 */
function frame(f: Focus, w: number, h: number, max: number) {
  const scale = Math.min(w / f.w, h / f.h, max);
  const fit = (box: number, size: number, centre: number) => {
    const at = box / 2 - centre * scale;
    const span = size * scale;
    if (span + 2 * EDGE <= box) return (box - span) / 2;
    return Math.min(EDGE, Math.max(box - span - EDGE, at));
  };
  return { scale, x: fit(w, APP.width, f.x + f.w / 2), y: fit(h, APP.height, f.y + f.h / 2) };
}

/** `end`: what the last chapter offers under its words (the page's download button). */
export function Walkthrough({ end }: { end?: ReactNode }) {
  const [scene, go] = useScene();
  const track = useRef<HTMLDivElement>(null);
  const view = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0, wide: true });

  useLayoutEffect(() => {
    const el = view.current;
    if (!el) return;
    const measure = () => setBox({ w: el.clientWidth, h: el.clientHeight, wide: window.innerWidth >= WIDE });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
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
  // The copy takes the left on even chapters and the right on odd ones; before the walk starts the whole app shows.
  const copyLeft = scene.ch < 1 || ch % 2 === 0 || chapter.id === "end";
  const shot: Shot = scene.ch < 0 ? ALL : chapter.shots[Math.min(scene.beat, chapter.shots.length - 1)]!;

  // Measured once the beat's changes land, and again once they have finished opening, so the camera settles on where they end up.
  const [focus, setFocus] = useState<Focus>(ALL);
  useEffect(() => {
    const root = () => view.current?.querySelector<HTMLElement>(".wt-app");
    const raf = requestAnimationFrame(() => setFocus(measure(shot, root())));
    const t = setTimeout(() => setFocus(measure(shot, root())), 700);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(t);
    };
  }, [shot, box.w, box.h]);

  const cam = box.w ? frame(focus, box.w, box.h, box.wide ? (shot === ALL ? 1 : 1.8) : 1.3) : { scale: 0.5, x: 0, y: 0 };

  return (
    <section ref={track} className="wt-track" style={{ height: N * 100 + "svh" }} aria-label="A walk through one chat in Dorks">
      <div className="wt-sticky" data-copy={copyLeft ? "left" : "right"}>
        <div className="wt-copy" aria-live="polite">
          <div key={ch} className="wt-copy-inner">
            <span className="wt-chapter-n">
              {String(ch + 1).padStart(2, "0")} / {String(N).padStart(2, "0")}
            </span>
            <h2 className="wt-copy-title">{chapter.title}</h2>
            <p className="wt-copy-body">{chapter.body}</p>
            {chapter.id === "end" ? end : null}
          </div>
          <nav className="wt-dots" aria-label="Chapters">
            {CHAPTERS.map((c, i) => (
              <button key={c.id} type="button" onClick={() => jump(i)} aria-label={c.title} aria-current={i === ch || undefined} className="wt-dot" />
            ))}
          </nav>
        </div>
        <div ref={view} className="wt-view">
          <div className="wt-camera" style={{ width: APP.width, height: APP.height, transform: "translate(" + cam.x + "px, " + cam.y + "px) scale(" + cam.scale + ")" }}>
            <AppReplica s={scene} />
          </div>
        </div>
      </div>
    </section>
  );
}

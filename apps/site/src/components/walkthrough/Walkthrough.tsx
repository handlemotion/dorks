import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { getLenis } from "#/lib/lenis";
import { AppReplica } from "./AppReplica";
import { APP, CHAPTERS, type Focus, type Scene } from "./scene";
import "./walkthrough.css";

// The landing page's guided walk: one replica of the app pinned to the screen while the page scrolls past it. Each chapter of
// CHAPTERS takes one screen of scroll; on entering one, the camera frames its part of the app and its beats play, so every section
// explains one thing the app does, shown on the app itself. Scrolling back shows a chapter's end state rather than replaying it.

const N = CHAPTERS.length;

const prefersReducedMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
/** Below this width the copy sits above the app instead of beside it. */
const WIDE = 1024;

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
const EDGE = 40;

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
  const focuses = (!box.wide && chapter.compact) || chapter.focus;
  const focus = focuses[Math.min(scene.ch < 0 ? 0 : scene.beat, focuses.length - 1)]!;
  const cam = box.w ? frame(focus, box.w, box.h, box.wide ? 1.15 : 0.9) : { scale: 0.5, x: 0, y: 0 };

  return (
    <section ref={track} className="wt-track" style={{ height: N * 100 + "svh" }} aria-label="A walk through one chat in Dorks">
      <div className="wt-sticky">
        <div className="wt-copy">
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
        <div ref={view} className="wt-view">
          <div className="wt-camera" style={{ width: APP.width, height: APP.height, transform: "translate(" + cam.x + "px, " + cam.y + "px) scale(" + cam.scale + ")" }}>
            <AppReplica s={scene} />
          </div>
        </div>
      </div>
    </section>
  );
}

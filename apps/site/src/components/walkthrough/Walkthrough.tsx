import { motion } from "motion/react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { getLenis } from "#/lib/lenis";
import { AppReplica } from "./AppReplica";
import { APP, CHAPTERS, type Scene, type Section } from "./scene";
import "./walkthrough.css";

// The landing page's guided walk: one replica of the app pinned to the screen while the page scrolls past it. Each chapter of
// CHAPTERS takes one screen of scroll and plays its beats on the app. Chapters come in threes, one three per part of the app (the
// chat, the details panel, the sidebar), and a three's copy sits beside its part: above the window for the chat, right of it for
// the details, left of it for the sidebar. The window is always whole; between threes it glides to make room for the copy, and
// the copy fades out and back in on its new side. Scrolling back shows a chapter's end state rather than replaying it.

const N = CHAPTERS.length;

const prefersReducedMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
/** Below this width the copy always sits above the app. */
const WIDE = 1024;
/** The page header's height, the copy column's width on wide screens, and the copy band's height above the window. */
const HEADER = 64;
const COLUMN = 380;
const BAND = 210;
const MARGIN = 40;

/** Where the copy sits for a section: above the window, or in a column on its right or left. */
type Layout = "top" | "right" | "left";
const LAYOUT: Record<Section | "intro", Layout> = { intro: "top", chat: "top", details: "right", sidebar: "left", end: "top" };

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

/** The whole window, fitted to what the layout leaves of a `w` × `h` screen. */
function place(layout: Layout, w: number, h: number, wide: boolean) {
  if (!wide) {
    // Narrow screens: the copy on top, the window under it at full width.
    const scale = (w - 32) / APP.width;
    return { scale, x: 16, y: HEADER + 190 };
  }
  const box =
    layout === "top"
      ? { x: MARGIN, y: HEADER + BAND, w: w - 2 * MARGIN, h: h - HEADER - BAND - MARGIN }
      : { x: layout === "left" ? COLUMN + MARGIN : MARGIN, y: HEADER + 24, w: w - COLUMN - 2 * MARGIN, h: h - HEADER - 24 - MARGIN };
  const scale = Math.min(box.w / APP.width, box.h / APP.height, 1);
  const ww = APP.width * scale;
  const wh = APP.height * scale;
  // Centred across a band; against the copy's side in a column layout, so the copy and the part it talks about sit together.
  const x = layout === "top" ? box.x + (box.w - ww) / 2 : layout === "right" ? box.x + box.w - ww : box.x;
  const y = layout === "top" ? box.y : box.y + (box.h - wh) / 2;
  return { scale, x, y };
}

/** `end`: what the last chapter offers under its words (the page's download button). */
export function Walkthrough({ end }: { end?: ReactNode }) {
  const [scene, go] = useScene();
  const track = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0, wide: true });

  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight, wide: window.innerWidth >= WIDE });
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

  const section: Section | "intro" = scene.ch < 0 ? "intro" : CHAPTERS[scene.ch]!.section;

  // The copy on screen trails the section: when the section changes, the old copy fades out, then the new one fades in on its side.
  const [shown, setShown] = useState(section);
  const leaving = shown !== section;
  useEffect(() => {
    if (shown === section) return;
    const t = setTimeout(() => setShown(section), prefersReducedMotion() ? 0 : 320);
    return () => clearTimeout(t);
  }, [section, shown]);

  const cam = size.w ? place(LAYOUT[section], size.w, size.h, size.wide) : null;
  const group = CHAPTERS.map((c, i) => ({ ...c, i })).filter((c) => c.section === shown);

  return (
    <section ref={track} id="why" className="wt-track" style={{ height: N * 100 + "svh" }} aria-label="A walk through one chat in Dorks">
      <div ref={stage} className="wt-sticky">
        {cam ? (
          <motion.div
            className="wt-camera"
            style={{ width: APP.width, height: APP.height, originX: 0, originY: 0 }}
            initial={false}
            animate={{ x: cam.x, y: cam.y, scale: cam.scale }}
            transition={prefersReducedMotion() ? { duration: 0 } : { type: "spring", visualDuration: 1.1, bounce: 0 }}
          >
            <AppReplica s={scene} />
          </motion.div>
        ) : null}
        {shown === "intro" ? null : (
          <div key={shown} className="wt-copy" data-layout={LAYOUT[shown]} data-leaving={leaving || undefined} aria-live="polite">
            <ol className="wt-chapters">
              {group.map((c) => (
                <li key={c.id} data-on={c.i === scene.ch || undefined} data-done={c.i < scene.ch || undefined}>
                  <button type="button" onClick={() => jump(c.i)} className="wt-chapter-title">
                    <span className="wt-chapter-n">{String(c.i + 1).padStart(2, "0")}</span>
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
          </div>
        )}
      </div>
    </section>
  );
}

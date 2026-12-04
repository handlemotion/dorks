import { motion } from "motion/react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { REPO_URL } from "@dorks/release";
import { getLenis } from "#/lib/lenis";
import { AppReplica } from "./AppReplica";
import { APP, CHAPTERS, type Scene, type Section } from "./scene";
import "./walkthrough.css";

// The landing page's guided walk: one replica of the app pinned to the screen while the page scrolls past it. Each chapter of
// CHAPTERS takes one screen of scroll and plays its beats on the app; the story only moves forward (see useScene). Chapters come in threes, one three per part of the app (the
// chat, the details panel, the sidebar), and a three's copy sits beside its part: above the window for the chat, right of it for
// the details, left of it for the sidebar. The window is always whole; between threes it glides to make room for the copy, and
// the copy fades out and back in on its new side.

const N = CHAPTERS.length;

/**
 * How much scroll each chapter gets, in units of 0.9 screen. The first chapter of a three gets more: the window glides and the copy
 * changes sides as it starts, and without the extra room a quick scroll passes it before its copy has faded in.
 */
const WEIGHT = CHAPTERS.map((c, i) => (i > 0 && CHAPTERS[i - 1]!.section !== c.section ? 1.8 : 1));
const STARTS = WEIGHT.map((_, i) => WEIGHT.slice(0, i).reduce((a, b) => a + b, 0));
const TOTAL = STARTS[N - 1]! + WEIGHT[N - 1]!;
/** The scroll before the first chapter, in the same units: the hero, whose window glides down into the walk as soon as the page scrolls. */
const INTRO = 0.02;
const UNIT = 0.9;

/** The chapter at `x` units into the walk. */
const chapterAtUnits = (x: number) => {
  let i = 0;
  while (i < N - 1 && STARTS[i + 1]! <= x) i++;
  return i;
};

const prefersReducedMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
/** Below this width the copy always sits above the app. */
const WIDE = 1024;
/** The page header's height, the copy column's width on wide screens, and the copy band's height above the window. */
const HEADER = 64;
const COLUMN = 380;
const BAND = 240;
const MARGIN = 40;

/** Where the copy sits for a section: above the window, or in a column on its right or left. */
type Layout = "hero" | "top" | "right" | "left";
const LAYOUT: Record<Section | "intro", Layout> = { intro: "hero", chat: "top", details: "right", sidebar: "left", end: "top" };

/** How long each beat takes while catching up to a chapter the visitor scrolled past. */
const CATCH_UP = 220;

/**
 * The story and the chapter in view. The story only moves forward: when the visitor is ahead of it, it plays every beat up to
 * the chapter in view (fast through the ones they skipped), then that chapter's beats at their own pace. Scrolling back changes
 * only what is being read.
 */
function useScene() {
  const [view, setView] = useState(-1);
  const [story, setStory] = useState({ ch: -1, beat: 0 });
  const go = useCallback((ch: number) => setView(ch), []);
  useEffect(() => {
    if (view <= story.ch && !(view === story.ch && story.beat < (CHAPTERS[view]?.beats.length ?? 0))) return;
    if (prefersReducedMotion()) {
      if (view > story.ch) setStory({ ch: view, beat: CHAPTERS[view]!.beats.length });
      return;
    }
    const beats: readonly number[] = story.ch >= 0 ? CHAPTERS[story.ch]!.beats : [];
    const next = story.ch >= 0 && story.beat < beats.length ? { ch: story.ch, beat: story.beat + 1 } : { ch: story.ch + 1, beat: 0 };
    const wait = story.ch < view ? (story.ch < 0 ? 0 : CATCH_UP) : beats[story.beat]!;
    const t = setTimeout(() => setStory(next), wait);
    return () => clearTimeout(t);
  }, [view, story]);
  const scene: Scene = { ...story, view };
  return [scene, go] as const;
}

/**
 * Where the window goes for a layout on a `w` × `h` screen. It is drawn large and anchored to the copy, so it runs off the
 * screen's bottom and its far side rather than floating in white: under a band of copy it is centred and runs off the bottom;
 * beside a column it sits against the column and runs off the opposite edge and the bottom.
 */
function place(layout: Layout, w: number, h: number, wide: boolean, extra = 0) {
  if (layout === "hero") {
    // Where the old hero's screenshot sat: under the headline and buttons, as wide as the hero's padding allows, off the bottom.
    if (!wide) {
      // On a phone, at the walk's own size and running off the right, as it will be a moment later.
      const y = HEADER + 360;
      return { scale: Math.max(0.5, (h - y + 24) / APP.height), x: 20, y };
    }
    const pad = Math.max(64, Math.min(140, w * 0.066));
    return { scale: Math.min(1.1, (w - pad * 2) / APP.width), x: pad, y: Math.min(h - 220, HEADER + 400) };
  }
  if (!wide) {
    // Narrow screens: the copy on top, the window under it, running off the right and bottom.
    const y = HEADER + 190 + extra;
    return { scale: Math.max(0.5, (h - y + 24) / APP.height), x: 16, y };
  }
  const scale = Math.max(0.78, Math.min(1.1, w / 1560));
  const ww = APP.width * scale;
  if (layout === "top") return { scale, x: (w - ww) / 2, y: HEADER + BAND + extra };
  const y = HEADER + 40;
  return { scale, x: layout === "right" ? w - COLUMN - MARGIN - ww : COLUMN + MARGIN, y };
}

/** A chapter's second line; its "Fork it" links to the repository. */
function Note({ text }: { text: string }) {
  const [before, after] = text.split("Fork it");
  return (
    <p className="wt-chapter-note">
      {before}
      {after === undefined ? null : (
        <>
          <a href={REPO_URL} target="_blank" rel="noreferrer">
            Fork it
          </a>
          {after}
        </>
      )}
    </p>
  );
}

/** `end`: what the last chapter offers under its words (the page's download button). */
/**
 * `hero`: what the page opens on, drawn over its own background behind the window until the walk starts. `onIntro`: told when
 * the page enters or leaves the hero, so the header can switch to its light-on-dark look over it.
 */
export function Walkthrough({ end, hero, onIntro }: { end?: ReactNode; hero?: ReactNode; onIntro?: (intro: boolean) => void }) {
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
      const x = Math.max(0, p) * (INTRO + TOTAL) - INTRO;
      go(x < 0 ? -1 : chapterAtUnits(x));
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
    const y = top + ((INTRO + STARTS[i]! + WEIGHT[i]! / 2) / (INTRO + TOTAL)) * (el.offsetHeight - window.innerHeight);
    const lenis = getLenis();
    if (lenis) lenis.scrollTo(y, { duration: 1.1 });
    else window.scrollTo({ top: y, behavior: "smooth" });
  };

  const section: Section | "intro" = scene.view < 0 ? "intro" : CHAPTERS[scene.view]!.section;

  // The copy on screen trails the section: when the section changes, the old copy fades out, then the new one fades in on its side.
  const [shown, setShown] = useState(section);
  const leaving = shown !== section;
  useEffect(() => {
    if (shown === section) return;
    const t = setTimeout(() => setShown(section), prefersReducedMotion() ? 0 : 320);
    return () => clearTimeout(t);
  }, [section, shown]);

  // The last chapter has a second line and the download button, so its band is taller.
  useEffect(() => onIntro?.(section === "intro"), [section, onIntro]);

  const cam = size.w ? place(LAYOUT[section], size.w, size.h, size.wide, section === "end" ? (size.wide ? 72 : 110) : 0) : null;
  const group = CHAPTERS.map((c, i) => ({ ...c, i })).filter((c) => c.section === shown);

  return (
    <section ref={track} id="why" className="wt-track" style={{ height: ((INTRO + TOTAL) * UNIT + 1) * 100 + "svh" }} aria-label="A walk through one chat in Dorks">
      <div ref={stage} className="wt-sticky">
        {hero ? (
          <div className="wt-hero" data-on={section === "intro" || undefined} aria-hidden={section !== "intro"}>
            {hero}
          </div>
        ) : null}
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
        {/* In the last chapter the window runs off the bottom just as the page scrolls on, so its cut edge fades out. */}
        <div className="wt-fade" data-on={section === "end" || undefined} aria-hidden="true" />
        {shown === "intro" ? null : (
          <div key={shown} className="wt-copy" data-layout={LAYOUT[shown]} data-leaving={leaving || undefined} aria-live="polite">
            <ol className="wt-chapters">
              {group.map((c) => (
                <li key={c.id} data-on={c.i === scene.view || undefined} data-done={c.i < scene.view || undefined}>
                  <button type="button" onClick={() => jump(c.i)} className="wt-chapter-title">
                    <span className="wt-chapter-n">{String(c.i + 1).padStart(2, "0")}</span>
                    {c.title}
                  </button>
                  <div className="wt-chapter-body">
                    <div>
                      <p>{c.body}</p>
                      {"note" in c ? <Note text={c.note} /> : null}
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

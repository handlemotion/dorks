import { motion } from "motion/react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { REPO_URL } from "@dorks/release";
import { getLenis } from "#/lib/lenis";
import { AppReplica } from "./AppReplica";
import { APP, CHAPTERS, viewing, type Scene, type Section } from "./scene";
import "./walkthrough.css";

// The landing page's guided walk: one replica of the app pinned to the screen while the page scrolls past it. Each chapter takes about one screen of scroll and plays its beats on the app. Chapters come in threes, one per part of the app (the
// chat, the details panel, the sidebar), and a three's copy sits beside its part: above the window for the chat, right of it for
// the details, left of it for the sidebar. The window is always whole; between threes it glides to make room for the copy, and
// the copy fades out and back in on its new side.

const N = CHAPTERS.length;

/** Give the first chapter in each section extra room for the window's move. */
const WEIGHT = CHAPTERS.map((c, i) => (i > 0 && CHAPTERS[i - 1]!.section !== c.section ? 1.15 : 1));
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

/** Skipped chapters land on their finished state. Only the chapter in view plays its beats. */
function useScene() {
  const [view, setView] = useState(-1);
  const [story, setStory] = useState({ ch: -1, beat: 0 });
  const go = useCallback((ch: number) => {
    setView(ch);
    if (ch < 0) return;
    const reduce = prefersReducedMotion();
    setStory((s) => (ch > s.ch || (reduce && ch === s.ch) ? { ch, beat: reduce ? CHAPTERS[ch]!.beats.length : 0 } : s));
  }, []);
  useEffect(() => {
    if (view < 0 || view !== story.ch) return;
    const wait = CHAPTERS[view]!.beats[story.beat];
    if (wait === undefined) return;
    const t = setTimeout(() => setStory((s) => (s === story ? { ...s, beat: s.beat + 1 } : s)), wait);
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
/** What the page outside the walk can do with it: jump to a chapter (the header's section navigator). */
export type WalkControl = { jump: (chapter: number) => void };

export function Walkthrough({
  end,
  hero,
  onIntro,
  onView,
  control,
}: {
  end?: ReactNode;
  hero?: ReactNode;
  onIntro?: (intro: boolean) => void;
  /** Told the chapter in view (-1 on the hero) whenever it changes. */
  onView?: (chapter: number) => void;
  control?: RefObject<WalkControl | null>;
}) {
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

  const shownView = useRef(-1);
  const show = useCallback(
    (i: number) => {
      if (i === shownView.current) return;
      shownView.current = i;
      go(i);
    },
    [go],
  );

  useEffect(() => {
    const onScroll = () => {
      const el = track.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const p = -r.top / (r.height - window.innerHeight);
      const x = Math.max(0, p) * (INTRO + TOTAL) - INTRO;
      show(x < 0 ? -1 : chapterAtUnits(x));
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [show]);

  const jump = (i: number) => {
    const el = track.current;
    if (!el) return;
    // The pinned window animates straight to the destination without visiting intermediate chapters.
    const top = el.getBoundingClientRect().top + window.scrollY;
    const y = top + ((INTRO + STARTS[i]! + WEIGHT[i]! / 2) / (INTRO + TOTAL)) * (el.offsetHeight - window.innerHeight);
    const lenis = getLenis();
    if (lenis) lenis.scrollTo(y, { immediate: true });
    else window.scrollTo({ top: y, behavior: "instant" });
    show(i);
  };

  const section: Section | "intro" = scene.view < 0 ? "intro" : CHAPTERS[scene.view]!.section;

  // The last chapter has a second line and the download button, so its band is taller.
  useEffect(() => onIntro?.(section === "intro"), [section, onIntro]);
  useEffect(() => onView?.(scene.view), [scene.view, onView]);
  useEffect(() => {
    if (control) control.current = { jump };
  });

  let cam = size.w ? place(LAYOUT[section], size.w, size.h, size.wide, section === "end" ? (size.wide ? 72 : 110) : 0) : null;
  if (cam && viewing(scene, "ship")) {
    if (size.wide) {
      // Frame the sidebar, Nerd chat, and the first 220px of its Sessions panel.
      cam.scale = Math.min(cam.scale, (size.w - cam.x - 12) / (280 + 440 + 220));
    } else {
      // Bring the Nerd's chat into the phone crop, as the app does when details are hidden.
      cam.scale = Math.min(0.9, size.w / 440);
      cam.x = -280 * cam.scale;
    }
  }

  return (
    <section ref={track} id="why" className="wt-track" style={{ height: ((INTRO + TOTAL) * UNIT + 1) * 100 + "svh" }} aria-label="A walk through one chat in Dorks">
      <div ref={stage} className="wt-sticky">
        {hero ? (
          <div className="wt-hero" data-on={section === "intro" || undefined} inert={section !== "intro"}>
            {hero}
          </div>
        ) : null}
        {cam ? (
          <motion.div
            className="wt-camera"
            style={{ width: APP.width, height: APP.height, originX: 0, originY: 0 }}
            initial={false}
            animate={{ x: cam.x, y: cam.y, scale: cam.scale }}
            transition={prefersReducedMotion() ? { duration: 0 } : { type: "spring", visualDuration: 0.65, bounce: 0 }}
          >
            <AppReplica s={scene} />
          </motion.div>
        ) : null}
        {/* In the last chapter the window runs off the bottom just as the page scrolls on, so its cut edge fades out. */}
        <div className="wt-fade" data-on={section === "end" || undefined} aria-hidden="true" />
        {(["chat", "details", "sidebar", "end"] as const).map((part) => {
          const visible = part === section;
          return (
            <div key={part} className="wt-copy" data-layout={LAYOUT[part]} data-visible={visible || undefined} inert={!visible} aria-live="polite">
              <ol className="wt-chapters">
                {CHAPTERS.map((c, i) =>
                  c.section === part ? (
                    <li key={c.id} data-on={i === scene.view || undefined} data-done={i < scene.view || undefined}>
                      <button type="button" onClick={() => jump(i)} className="wt-chapter-title" aria-current={i === scene.view ? "step" : undefined}>
                        <span className="wt-chapter-n">{String(i + 1).padStart(2, "0")}</span>
                        {c.title}
                      </button>
                      <div className="wt-chapter-body" inert={i !== scene.view}>
                        <div>
                          <p>{c.body}</p>
                          {"note" in c ? <Note text={c.note} /> : null}
                          {c.id === "end" ? end : null}
                        </div>
                      </div>
                    </li>
                  ) : null,
                )}
              </ol>
            </div>
          );
        })}
      </div>
    </section>
  );
}

import { useRef, useState, useSyncExternalStore } from "react";
import { ArrowDownIcon, ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { AppleIcon } from "#/components/icons";
import { Button } from "#/components/ui/button";
import type { MacRelease } from "#/lib/release";
import { DOWNLOAD_URL, downloadTitle, useMacRelease } from "#/components/Download";
import { HeroCopy } from "#/components/Hero";
import { SiteHeader } from "#/components/SiteHeader";
import { CHAPTERS } from "./scene";
import { Walkthrough, type WalkControl } from "./Walkthrough";

/** The walk's sections, in order, as the chapters each one holds: 01–03, 04–06, 07–09, 10. */
const SECTIONS = CHAPTERS.reduce<number[][]>((all, c, i) => {
  if (i > 0 && CHAPTERS[i - 1]!.section === c.section) all.at(-1)!.push(i);
  else all.push([i]);
  return all;
}, []);

/**
 * The header's middle control: on the hero, an arrow down into the first section; in the walk, ‹ 2/4 › to step between sections
 * (each a part of the app, so each step is one move of the window).
 */
function SectionNav({ view, light, onJump }: { view: number; light: boolean; onJump: (chapter: number) => void }) {
  const variant = light ? "navLight" : "nav";
  if (view < 0)
    return (
      <Button variant={variant} size="icon-sm" aria-label="Start the walkthrough" onClick={() => onJump(0)}>
        <ArrowDownIcon strokeWidth={1.5} />
      </Button>
    );
  const at = SECTIONS.findIndex((s) => s.includes(view));
  const go = (n: number) => onJump(SECTIONS[n]![0]!);
  return (
    <div className="flex items-center" role="group" aria-label="Walkthrough sections">
      <Button variant={variant} size="icon-sm" aria-label="Previous section" disabled={at === 0} onClick={() => go(at - 1)}>
        <ChevronLeftIcon strokeWidth={1.5} />
      </Button>
      <span className={"min-w-7 text-center text-sm tabular-nums " + (light ? "text-neutral-500" : "text-white/80")} aria-live="polite">
        {at + 1}/{SECTIONS.length}
      </span>
      <Button variant={variant} size="icon-sm" aria-label="Next section" disabled={at === SECTIONS.length - 1} onClick={() => go(at + 1)}>
        <ChevronRightIcon strokeWidth={1.5} />
      </Button>
    </div>
  );
}

// The landing page: the hero, whose app window then glides down into a walk through one chat in the app (Walkthrough.tsx).

export const DESKTOP_WALKTHROUGH = "(min-width: 64rem)";

function subscribeToDesktopWidth(onChange: () => void) {
  const media = window.matchMedia(DESKTOP_WALKTHROUGH);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

export function Landing({ release }: { release: MacRelease | null }) {
  // Unmount the walkthrough on resize so it releases any scroll hold.
  const desktop = useSyncExternalStore(
    subscribeToDesktopWidth,
    () => window.matchMedia(DESKTOP_WALKTHROUGH).matches,
    () => true,
  );
  return desktop ? <DesktopLanding release={release} /> : null;
}

function DesktopLanding({ release: built }: { release: MacRelease | null }) {
  const release = useMacRelease(built);
  const [intro, setIntro] = useState(true);
  const [view, setView] = useState(-1);
  const walk = useRef<WalkControl>(null);
  return (
    <>
      <SiteHeader release={release} light={!intro} middle={<SectionNav view={view} light={!intro} onJump={(i) => walk.current?.jump(i)} />} />

      <Walkthrough
        onIntro={setIntro}
        onView={setView}
        control={walk}
        hero={
          <div className="relative h-full overflow-hidden bg-[#b7a29e]">
            <img
              src="/hero-bg.webp"
              alt=""
              width={1672}
              height={941}
              draggable={false}
              fetchPriority="high"
              className="pointer-events-none absolute inset-0 h-full w-full object-cover object-center select-none"
            />
            <div className="relative z-10 flex justify-center px-5 pt-28 sm:pt-[120px]">
              <HeroCopy release={release} />
            </div>
          </div>
        }
        end={
          <div className="wt-chapter-end flex flex-col items-start gap-2">
            <Button variant="solidDark" size="default" nativeButton={false} title={downloadTitle(release)} render={<a href={DOWNLOAD_URL} />}>
              <AppleIcon className="-mt-0.5" />
              Download for Mac
            </Button>
          </div>
        }
      />
    </>
  );
}

import { ChevronDown } from "lucide-react";
import { useEffect, useRef, useState, type Ref } from "react";
import { DorksMark } from "#/components/DorksMark";
import { AppleIcon } from "#/components/icons";
import { Button as PressScale } from "#/components/animate-ui/primitives/buttons/button";
import { Button } from "#/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "#/components/ui/dropdown-menu";
import { subscribeLenisScroll } from "#/lib/lenis";
import { RELEASES_URL } from "@dorks/release";
import { formatSize, type MacRelease } from "#/lib/release";
import { DOWNLOAD_URL, DownloadDetails, downloadTitle, useMacRelease } from "./Download";
import { LOGIN_URL, SiteHeader } from "./SiteHeader";

/** A barely-there float: up a hair and a touch larger on hover, settles back and slightly in on press. */
const FLOAT = { whileHover: { scale: 1.006, y: -1 }, whileTap: { scale: 0.992, y: 0 } };

/** The hero's words and buttons: the mark, the headline, Download for Mac with its menu, Log In, and the build's details. */
export function HeroCopy({ release, copyRef, className }: { release: MacRelease | null; copyRef?: Ref<HTMLDivElement>; className?: string }) {
  return (
    <div ref={copyRef} className={"relative z-0 flex w-full max-w-[568px] shrink-0 flex-col items-center gap-8 will-change-[transform,opacity] " + (className ?? "")}>
      <div className="flex w-full flex-col items-center gap-4 text-center">
        <DorksMark size={36} className="text-white" />
        <h1 className="font-serif text-[36px] font-normal leading-[1.3] tracking-normal text-white sm:text-[45px]">
          Dorks is the last ADE
          <br />
          you&rsquo;ll ever install.
        </h1>
      </div>

      <div className="flex flex-col items-center gap-5">
        <div className="flex flex-wrap items-center justify-center gap-2.5">
          <PressScale asChild {...FLOAT}>
            <div className="inline-flex h-9 items-center rounded-full bg-white outline-2 outline-offset-2 outline-transparent transition-[outline-color] duration-150 has-[:focus-visible]:outline-white/80">
              <Button variant="splitPrimary" size="splitMain" nativeButton={false} title={downloadTitle(release)} render={<a href={DOWNLOAD_URL} />}>
                <AppleIcon className="-mt-0.5" />
                <span>Download for Mac</span>
              </Button>

              <DropdownMenu>
                <DropdownMenuTrigger render={<Button variant="splitTrigger" size="splitEnd" aria-label="More download options" />}>
                  <ChevronDown className="size-3.5 stroke-[1.75]" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" sideOffset={8}>
                  <DropdownMenuItem render={<a href={DOWNLOAD_URL} />}>
                    <span>Apple silicon (.dmg)</span>
                    <span className="text-xs text-neutral-400 tabular-nums">{release ? formatSize(release.size) : "macOS"}</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem render={<a href={RELEASES_URL} target="_blank" rel="noreferrer" />}>
                    <span>All releases</span>
                    <span className="text-xs text-neutral-400">GitHub</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem render={<a href="/docs/quickstart" />}>
                    <span>Quickstart guide</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </PressScale>

          <PressScale asChild {...FLOAT}>
            <Button variant="glass" size="default" nativeButton={false} render={<a href={LOGIN_URL} />}>
              Log In
            </Button>
          </PressScale>
        </div>
        <DownloadDetails release={release} short className="text-sm text-white/90" />
      </div>
    </div>
  );
}

export function Hero({ release: built }: { release: MacRelease | null }) {
  const release = useMacRelease(built);
  const sectionRef = useRef<HTMLElement>(null);
  const bgRef = useRef<HTMLImageElement>(null);
  const copyRef = useRef<HTMLDivElement>(null);
  const graphicRef = useRef<HTMLDivElement>(null);
  const [onLightSurface, setOnLightSurface] = useState(false);

  useEffect(() => {
    const updateNavState = () => {
      const section = sectionRef.current;
      const graphic = graphicRef.current;
      const overGraphic = graphic ? graphic.getBoundingClientRect().top <= 56 : false;
      const pastHero = section ? section.getBoundingClientRect().bottom <= 56 : false;
      setOnLightSurface(overGraphic || pastHero);
    };

    const applyParallax = (scroll: number) => {
      const section = sectionRef.current;
      if (!section) return;

      const height = section.offsetHeight || window.innerHeight;
      const progress = Math.min(Math.max(scroll / height, 0), 1);

      if (bgRef.current) {
        bgRef.current.style.transform = `translate3d(0, ${(progress * 24).toFixed(2)}px, 0)`;
      }
      if (copyRef.current) {
        copyRef.current.style.transform = `translate3d(0, ${(progress * 44).toFixed(2)}px, 0)`;
        copyRef.current.style.opacity = (1 - progress * 0.72).toFixed(3);
      }
      if (graphicRef.current) {
        graphicRef.current.style.transform = `translate3d(0, ${(-progress * 104).toFixed(2)}px, 0)`;
      }

      updateNavState();
    };

    const unsubscribe = subscribeLenisScroll(applyParallax);
    const onNativeScroll = () => updateNavState();
    window.addEventListener("scroll", onNativeScroll, { passive: true });
    updateNavState();

    return () => {
      unsubscribe();
      window.removeEventListener("scroll", onNativeScroll);
    };
  }, []);

  return (
    <>
      <SiteHeader release={release} light={onLightSurface} />

      <section ref={sectionRef} className="relative flex min-h-[90svh] w-full flex-col overflow-hidden border-b border-[#eaeaea] bg-[#b7a29e] text-white lg:h-[90svh] lg:min-h-[760px]">
        <img
          ref={bgRef}
          src="/hero-bg.webp"
          alt=""
          aria-hidden="true"
          width={1672}
          height={941}
          draggable={false}
          fetchPriority="high"
          className="pointer-events-none absolute -inset-y-6 inset-x-0 h-[calc(100%+48px)] w-full object-cover object-center will-change-transform select-none [-webkit-user-drag:none]"
        />

        <main className="relative z-10 mx-auto flex w-full flex-1 flex-col items-center px-5 pt-28 sm:px-12 sm:pt-[120px] lg:px-[clamp(64px,6.6vw,140px)]">
          <HeroCopy release={release} copyRef={copyRef} />

          <div ref={graphicRef} className="relative z-10 mt-14 flex w-full flex-1 pb-10 will-change-transform sm:mt-[80px] lg:min-h-0 lg:pb-0">
            <img
              src="/hero-app.webp"
              alt="Dorks desktop workspace showing an agent session alongside a merged pull request"
              width={3360}
              height={2040}
              draggable={false}
              className="block h-auto w-full rounded-[10px] object-cover object-top select-none [-webkit-user-drag:none] lg:min-h-full lg:rounded-b-none"
            />
          </div>
        </main>
      </section>
    </>
  );
}

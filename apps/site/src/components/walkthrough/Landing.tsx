import { useState } from "react";
import { AppleIcon } from "#/components/icons";
import { Button } from "#/components/ui/button";
import type { MacRelease } from "#/lib/release";
import { DOWNLOAD_URL, downloadTitle, useMacRelease } from "#/components/Download";
import { HeroCopy } from "#/components/Hero";
import { SiteHeader } from "#/components/SiteHeader";
import { Walkthrough } from "./Walkthrough";

// The landing page: the hero, whose app window then glides down into a walk through one chat in the app (Walkthrough.tsx).

export function Landing({ release: built }: { release: MacRelease | null }) {
  const release = useMacRelease(built);
  const [intro, setIntro] = useState(true);
  return (
    <>
      <SiteHeader release={release} light={!intro} />

      <Walkthrough
        onIntro={setIntro}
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

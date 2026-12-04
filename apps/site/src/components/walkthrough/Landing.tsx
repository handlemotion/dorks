import { AppleIcon } from "#/components/icons";
import { Button } from "#/components/ui/button";
import type { MacRelease } from "#/lib/release";
import { DOWNLOAD_URL, DownloadDetails, downloadTitle, useMacRelease } from "#/components/Download";
import { SiteHeader } from "#/components/SiteHeader";
import { Walkthrough } from "./Walkthrough";

// The landing page: one line on what Dorks is, then a walk through one chat in the app (Walkthrough.tsx).

export function Landing({ release: built }: { release: MacRelease | null }) {
  const release = useMacRelease(built);
  return (
    <>
      <SiteHeader release={release} light />

      <section className="px-6 pt-[clamp(120px,20svh,200px)] pb-[clamp(48px,8svh,88px)] text-center">
        <h1 className="mx-auto max-w-[760px] font-serif text-[40px] leading-[1.15] text-neutral-950 sm:text-[56px]">Coding agents that see it through to production.</h1>
        <p className="mx-auto mt-6 max-w-[520px] text-[17px] leading-[24px] text-neutral-500">
          Dorks gives every agent its own machine, a way to test its work on real servers, and the job of getting it live. Here is one chat, start to finish.
        </p>
        <div className="mt-8 flex flex-col items-center gap-3">
          <Button variant="solidDark" size="default" nativeButton={false} title={downloadTitle(release)} render={<a href={DOWNLOAD_URL} />}>
            <AppleIcon className="-mt-0.5" />
            Download for Mac
          </Button>
          <DownloadDetails release={release} short className="text-neutral-400" />
        </div>
      </section>

      <Walkthrough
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

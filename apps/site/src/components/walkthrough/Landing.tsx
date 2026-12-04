import { DorksMark } from "#/components/DorksMark";
import { AppleIcon } from "#/components/icons";
import { Button } from "#/components/ui/button";
import type { MacRelease } from "#/lib/release";
import { DOWNLOAD_URL, DownloadDetails, downloadTitle, useMacRelease } from "#/components/Download";
import { Walkthrough } from "./Walkthrough";

// The landing page: one line on what Dorks is, then a walk through one chat in the app (Walkthrough.tsx).

export function Landing({ release: built }: { release: MacRelease | null }) {
  const release = useMacRelease(built);
  return (
    <>
      <header className="fixed inset-x-0 top-0 z-40 flex h-16 items-center justify-between bg-white/90 px-4 backdrop-blur-md sm:px-6">
        <a href="/" aria-label="Dorks" className="inline-flex size-8 items-center justify-center text-neutral-950">
          <DorksMark size={24} />
        </a>
        <nav aria-label="Primary" className="flex items-center gap-1.5">
          <Button variant="navLight" size="sm" className="max-sm:hidden" nativeButton={false} render={<a href="#pricing" />}>
            Pricing
          </Button>
          <Button variant="navLight" size="sm" className="max-sm:hidden" nativeButton={false} render={<a href="/docs" />}>
            Docs
          </Button>
          <Button variant="navLight" size="sm" nativeButton={false} render={<a href="/login" />}>
            Log In
          </Button>
          <Button variant="solidDark" size="sm" nativeButton={false} title={downloadTitle(release)} render={<a href={DOWNLOAD_URL} />}>
            <AppleIcon className="-mt-0.5" />
            Download
          </Button>
        </nav>
      </header>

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

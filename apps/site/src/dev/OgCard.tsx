import { DorkFace, DorksLogo } from "@dorks/ui/dork-face";
import { LOADER_BALL, LOADER_DORKS } from "@dorks/ui/dork-loader";

/** The loader's five dorks (DorkLoader), held still where they sit at rest: evenly round the circle, clockwise from the top. */
function StillLoader({ size }: { size: number }) {
  const ball = Math.round(size * LOADER_BALL);
  const r = (size - ball) / 2;
  return (
    <div aria-hidden className="relative shrink-0" style={{ width: size, height: size }}>
      {LOADER_DORKS.map(({ seed, traits }, i) => {
        const a = ((2 * Math.PI) / LOADER_DORKS.length) * i;
        return (
          <span key={seed} className="absolute" style={{ left: size / 2 + r * Math.sin(a) - ball / 2, top: size / 2 - r * Math.cos(a) - ball / 2 }}>
            <DorkFace state="awake" seed={seed} traits={traits} size={ball} label="" />
          </span>
        );
      })}
    </div>
  );
}

/**
 * dorks.build's link preview (public/og.png, 1200×630): the Dorks logo and name over the headline on the left, the loader's five dorks
 * on the right, on the hero's sunlit wall. scripts/og-image.mjs screenshots it from astro dev (/dev/og).
 */
export function OgCard() {
  return (
    <div className="relative flex h-[630px] w-[1200px] items-center overflow-hidden bg-[#b7a29e]">
      <img src="/hero-bg.webp" alt="" className="absolute inset-0 size-full object-cover" />
      <div className="relative flex w-full items-center justify-between pr-[96px] pl-[96px]">
        <div className="flex flex-col gap-9">
          <div className="flex items-center gap-4">
            <DorksLogo size={60} label="" />
            <span className="text-[46px] leading-none font-semibold tracking-[-0.02em] text-neutral-950">Dorks</span>
          </div>
          {/* Base.astro's og:image:alt says the same. */}
          <h1 className="font-serif text-[68px] leading-[1.12] font-normal tracking-[-0.01em] text-neutral-950">
            Bots you message
            <br />
            that ship your code.
          </h1>
        </div>
        <StillLoader size={400} />
      </div>
    </div>
  );
}

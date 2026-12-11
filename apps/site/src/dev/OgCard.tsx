import { DorkFace } from "@dorks/ui/dork-face";
import { LOADER_DORKS } from "@dorks/ui/dork-loader";

/** The ring's half-width and half-height and the balls' size (px): stretched to the card, so the balls at the top and bottom run a
 * little off its edges and the ones at the sides clear the words. */
const RING_X = 440;
const RING_Y = 290;
const BALL = 210;
/** Where we catch the spin (degrees clockwise from the top, for the first ball), and each ball's lag behind the one ahead, as in the
 * loader's chase (DorkLoader's TRAIL_MS), so they bunch a little as they speed up. */
const AT = 60;
const LAG = 5;
/** The smear behind each ball: how far back (degrees), how strong and how blurred. */
const SMEAR = [
  { back: 16, opacity: 0.14, blur: 9 },
  { back: 8, opacity: 0.24, blur: 5 },
];

/**
 * The loader's five dorks (LOADER_DORKS, as DorkLoader deals them), caught mid-turn round the card's centre: evenly round the
 * ring as in the loader (Sunset, the brand's colour, in full view at the upper right), each trailing the one ahead a little, a faint smear behind each.
 */
function SpinningLoader() {
  const n = LOADER_DORKS.length;
  const place = (deg: number) => {
    const a = (deg * Math.PI) / 180;
    return { left: 600 + RING_X * Math.sin(a) - BALL / 2, top: 315 - RING_Y * Math.cos(a) - BALL / 2 };
  };
  return (
    <div aria-hidden className="absolute inset-0">
      {LOADER_DORKS.map(({ seed, traits }, i) => {
        const deg = AT + (360 / n) * i - (n - 1 - i) * LAG + LAG * 2;
        return (
          <span key={seed}>
            {SMEAR.map(({ back, opacity, blur }) => (
              <span key={back} className="absolute" style={{ ...place(deg - back), opacity, filter: `blur(${blur}px)` }}>
                <DorkFace state="awake" seed={seed} traits={traits} size={BALL} label="" />
              </span>
            ))}
            <span className="absolute" style={place(deg)}>
              <DorkFace state="awake" seed={seed} traits={traits} size={BALL} label="" />
            </span>
          </span>
        );
      })}
    </div>
  );
}

/**
 * dorks.build's link preview (public/og.png, 1200×630): the loader's five dorks caught mid-spin round the card's centre, running off
 * its edges, round the headline in white on the hero's sunlit wall. scripts/og-image.mjs screenshots it from astro dev (/dev/og).
 */
/** `headline`: the words, `|` where the line breaks. */
export function OgCard({ headline = "Dorks is the last ADE|you’ll ever install." }: { headline?: string }) {
  return (
    <div className="relative h-[630px] w-[1200px] overflow-hidden bg-[#b7a29e]">
      <img src="/hero-bg.webp" alt="" className="absolute inset-0 size-full object-cover" />
      {/* A soft shade behind the words, so white holds on the light wall. */}
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,rgba(70,40,50,0.38),rgba(70,40,50,0.08)_70%)]" />
      <SpinningLoader />
      {/* The homepage hero's headline (Hero.tsx, HeroCopy), so the preview matches the site; Base.astro's og:image:alt says the same. */}
      <h1 className="absolute inset-0 flex flex-col items-center justify-center text-center font-serif text-[58px] leading-[1.12] font-normal tracking-[-0.01em] text-white [text-shadow:0_2px_24px_rgba(60,30,40,0.35)]">
        {headline.split("|").map((part) => (
          <span key={part} className="block">
            {part}
          </span>
        ))}
      </h1>
    </div>
  );
}

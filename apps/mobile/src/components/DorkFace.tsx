import { faceDrawing, faceRound as n, type FaceMood, type FaceState, type FaceTraits } from "@dorks/shared";
import { useId } from "react";
import { View } from "react-native";
import Svg, { Circle, ClipPath, Defs, Ellipse, G, Path, RadialGradient, Stop } from "react-native-svg";
import { DORK_STATE_LABEL } from "@/lib/dorkState";
import { useColors, useIsDark } from "@/lib/theme";

export { sentBubble } from "@dorks/shared";
export type { FaceMood, FaceState, FaceTraits } from "@dorks/shared";

/**
 * A dork's face, as on the desktop (apps/web/src/components/DorkFace.tsx): a soft orb in the dork's own colours with its face drawn
 * in clean lines. The face itself (colours, eyes, lenses, mouth, already wrapped onto the ball) comes from @dorks/shared
 * (`faceDrawing`), so the same seed draws the same face on both.
 *
 * The desktop's orb is four blurred colour blobs and film grain (SVG filters). Here each blob is an ellipse filled with a radial
 * gradient whose stops follow the blurred blob's falloff (`blobStops`), with no filters and no grain. Status: asleep, the one grey
 * sleeping face; error, red; every other state keeps the dork's face. In dark mode the edge glows; in light mode it deepens.
 *
 * A worker wears `fill="none"`, as on the desktop: the same face with no orb, fitted to its box, in the muted text colour (danger on error).
 */

/** The desktop's blob blur (feGaussianBlur stdDeviation), in the 100-unit box. */
const BLUR = 10;
/** How far past its edge a blob's blur reaches (in standard deviations). */
const REACH = 2.5;

/** The four blobs, as the desktop places them: top, left, right, bottom. */
const BLOBS = [
  { key: "top", cx: 50, cy: 20, rx: 30, ry: 22 },
  { key: "left", cx: 8, cy: 48, rx: 20, ry: 26 },
  { key: "right", cx: 92, cy: 48, rx: 20, ry: 26 },
  { key: "bottom", cx: 50, cy: 90, rx: 44, ry: 26 },
] as const;

/** The normal distribution's CDF (Abramowitz and Stegun 7.1.26 for erf). */
function phi(x: number) {
  const z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * z);
  const erf = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496735) * t + 0.254829592) * t * Math.exp(-z * z);
  return 0.5 * (1 + (x < 0 ? -erf : erf));
}

/** How much of a blurred span `r` either side of 0 is left at `x`. */
const blurred = (x: number, r: number) => phi((r - x) / BLUR) - phi((-r - x) / BLUR);

/**
 * A blurred ellipse as radial-gradient stops over an ellipse REACH blurs wider: the opacity along its two axes, averaged, so its
 * middle is as solid as the desktop's blob and its edge fades over the same distance.
 */
export function blobStops(rx: number, ry: number, count = 10) {
  const [ox, oy] = [rx + REACH * BLUR, ry + REACH * BLUR];
  return Array.from({ length: count + 1 }, (_, i) => {
    const t = i / count;
    const along = (blurred(t * ox, rx) * blurred(0, ry) + blurred(0, rx) * blurred(t * oy, ry)) / 2;
    return { offset: t, opacity: Math.round(along * 1000) / 1000 };
  });
}

const STOPS = BLOBS.map((b) => blobStops(b.rx, b.ry));

export function DorkFace({
  seed,
  state: status = "awake",
  asleep: showAsleep,
  size = 40,
  traits,
  mood,
  label,
  fill = "ball",
  tone,
}: {
  /** The dork's face seed (its saved one, else its id): the same seed always draws the same face. */
  seed?: string;
  /** Its status: asleep is the grey sleeping face, error is red; the rest keep its face. */
  state?: FaceState;
  /** Draws `asleep` as asleep (grey orb, eyes closed). Off, an asleep dork wears its own colour and face, faded, so sleeping dorks
   * stay told apart: only the dork's own page and the empty states pass it (the desktop's Details header). */
  asleep?: boolean;
  size?: number;
  /** Fixes some of the face's traits instead of reading them from `seed`. */
  traits?: Partial<FaceTraits>;
  /** How it feels now; without one, its resting mood. */
  mood?: FaceMood;
  /** Accessible label; without one, the state's. */
  label?: string;
  /** `ball`: the face on its orb. `none`: the face alone, fitted to its box, in the muted text colour (a worker's mark). */
  fill?: "ball" | "none";
  /** `grey`: the asleep grey orb with the face awake, in any mood (empty states). */
  tone?: "grey";
}) {
  const dim = status === "asleep" && !showAsleep;
  const state: FaceState = dim ? "awake" : status;
  // An asleep dork that keeps its own face fades back, as the desktop's dims (dork-face.tsx DIM).
  const box = { width: size, height: size, ...(dim ? { opacity: 0.5 } : {}) };
  const dark = useIsDark();
  const c = useColors();
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const d = faceDrawing({ state, seed, traits, mood, size, fill, tone });
  const p = d.palette;
  const id = (name: string) => `df-${name}-${uid}`;
  // A bare face is scaled about the middle of its lines (`fit`) and moved so that point is the box's middle, as the desktop's is.
  const fit = d.fit ? `translate(50 50) scale(${n(d.fit.scale)}) translate(${n(-d.fit.cx)} ${n(-d.fit.cy)})` : undefined;
  const face = (
    <G transform={fit}>
      {d.openEyes.map((e) => (
        <Ellipse key={e.x} cx={e.cx} cy={e.cy} rx={e.w / 2} ry={e.h / 2} fill={d.line} transform={e.tilt ? `rotate(${e.tilt} ${e.cx} ${e.cy})` : undefined} />
      ))}
      {/* Every line one width, with round caps and joins (`faceDrawing`'s `stroke`); an open grin is also filled. */}
      <G fill="none" stroke={d.line} strokeWidth={d.stroke} strokeLinecap="round" strokeLinejoin="round">
        {d.lenses.map((path, i) => (
          <Path key={`lens${i}`} d={path} />
        ))}
        {d.closedEyes.map((path, i) => (
          <Path key={`eye${i}`} d={path} />
        ))}
        <Path d={d.mouth.d} fill={d.mouth.fill ?? "none"} />
      </G>
    </G>
  );
  if (d.fit)
    return (
      <View accessibilityRole="image" accessibilityLabel={label ?? DORK_STATE_LABEL[status]} style={box}>
        <Svg width={size} height={size} viewBox="0 0 100 100" color={state === "error" ? c.danger : c.muted}>
          {face}
        </Svg>
      </View>
    );
  return (
    <View accessibilityRole="image" accessibilityLabel={label ?? DORK_STATE_LABEL[status]} style={box}>
      <Svg width={size} height={size} viewBox="0 0 100 100">
        <Defs>
          <ClipPath id={id("clip")}>
            <Circle cx="50" cy="50" r="46" />
          </ClipPath>
          {BLOBS.map((b, i) => (
            <RadialGradient key={b.key} id={id(b.key)} cx="50%" cy="50%" r="50%">
              {STOPS[i]!.map((s) => (
                <Stop key={s.offset} offset={s.offset} stopColor={p[b.key]} stopOpacity={s.opacity} />
              ))}
            </RadialGradient>
          ))}
          {/* Light: the edge deepens into the orb's own colour. Dark: it glows, in a light tint of its colours. */}
          <RadialGradient id={id("edge")} cx="50%" cy="50%" r="50%">
            <Stop offset={0.8} stopColor={d.edge} stopOpacity={0} />
            <Stop offset={1} stopColor={d.edge} stopOpacity={0.4} />
          </RadialGradient>
          <RadialGradient id={id("rim")} cx="50%" cy="50%" r="50%">
            <Stop offset={0.68} stopColor={p.rim} stopOpacity={0} />
            <Stop offset={0.9} stopColor={p.rim} stopOpacity={0.45} />
            <Stop offset={1} stopColor={p.rim} stopOpacity={0.95} />
          </RadialGradient>
        </Defs>
        <G clipPath={`url(#${id("clip")})`}>
          <Circle cx="50" cy="50" r="46" fill={p.base} />
          {BLOBS.map((b) => (
            <Ellipse key={b.key} cx={b.cx} cy={b.cy} rx={b.rx + REACH * BLUR} ry={b.ry + REACH * BLUR} fill={`url(#${id(b.key)})`} />
          ))}
          {dark ? (
            <Circle cx="50" cy="50" r="46" fill={`url(#${id("rim")})`} />
          ) : (
            <>
              <Circle cx="50" cy="50" r="46" fill={`url(#${id("edge")})`} />
              {/* A crisp line at the edge (half of it, inside the clip). */}
              <Circle cx="50" cy="50" r="46" fill="none" stroke={d.edge} strokeOpacity={0.7} strokeWidth={3} />
            </>
          )}
          {/* Dark: a sleeping orb dims, as the desktop's does. */}
          {dark && state === "asleep" && <Circle cx="50" cy="50" r="46" fill="#000000" fillOpacity={0.25} />}
        </G>
        {face}
      </Svg>
    </View>
  );
}

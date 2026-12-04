import type { DorkState } from "@dorks/shared";
import { StyleSheet, View } from "react-native";
import Animated, { cubicBezier, css, useReducedMotion } from "react-native-reanimated";
import { useColors } from "@/lib/theme";

// The desktop's dork status mark (apps/web/src/components/DorkIcon.tsx) drawn with views: three stacked lobes, one flat colour.
// The mark is the union of three ellipses (160 by 80 in a 206.186 box, 60 apart), so overlapping views draw it exactly.

export type DorkIconState = "working" | "awake" | "asleep" | "attention" | "error";

export const DORK_ICON_LABEL: Record<DorkIconState, string> = { attention: "Needs attention", working: "Working", awake: "Awake", error: "Error", asleep: "Asleep" };

/** Attention first, then movement (the desktop's rule). Unread is not a state of the mark: a row shows it as an `UnreadDot` at its end. */
export function dorkIconState(state: DorkState | undefined, opts?: { attention?: boolean }): DorkIconState {
  if (opts?.attention) return "attention";
  switch (state) {
    case "creating":
    case "waking":
    case "working":
      return "working";
    case "idle":
      return "awake";
    case "error":
      return "error";
    default:
      return "asleep";
  }
}

const BOX = 206.186;
const PAD = 3.093;
const LOBE = { left: (20 + PAD) / BOX, width: 160 / BOX, height: 80 / BOX, tops: [PAD / BOX, (60 + PAD) / BOX, (120 + PAD) / BOX] };
/** Blue means only working; yellow means only that the dork needs the owner's answer. */
const WORKING = "#0e6fff";
const ATTENTION = "#ffb000";

const ease = cubicBezier(0.4, 0, 0.2, 1);
/** The desktop's dork-flap-cycle: a lobe grows in at the bottom, rises one lobe at a time and shrinks away at the top. */
const flapCycle = css.keyframes({
  "0%": { opacity: 0, transform: [{ translateY: "115%" }, { scale: 0 }], animationTimingFunction: ease },
  "8%": { opacity: 1 },
  "25%": { opacity: 1, transform: [{ translateY: "75%" }, { scale: 1 }], animationTimingFunction: ease },
  "50%": { opacity: 1, transform: [{ translateY: "0%" }, { scale: 1 }], animationTimingFunction: ease },
  "75%": { opacity: 1, transform: [{ translateY: "-75%" }, { scale: 1 }], animationTimingFunction: ease },
  "92%": { opacity: 1 },
  "100%": { opacity: 0, transform: [{ translateY: "-115%" }, { scale: 0 }] },
});
const CYCLE_MS = 6400;
/** Where each flap rests without motion: the three lobes, the fourth hidden. */
const STILL = [{ transform: [{ translateY: "-75%" as const }] }, {}, { transform: [{ translateY: "75%" as const }] }, { opacity: 0 }];

function Lobes({ size, color, inset = 0 }: { size: number; color: string; inset?: number }) {
  return LOBE.tops.map((top) => (
    <View
      key={top}
      style={[s.lobe, { left: LOBE.left * size + inset, top: top * size + inset, width: LOBE.width * size - inset * 2, height: LOBE.height * size - inset * 2, backgroundColor: color }]}
    />
  ));
}

/**
 * The status mark beside a chat. Working: blue with moving flaps; attention: amber with moving flaps (it needs the owner's answer);
 * awake: still light grey (it takes the next message); asleep: the outline in muted grey; error: red. `surface` is the fill behind the mark, which
 * the asleep outline's inside takes.
 */
export function DorkIcon({ state, size = 16, surface }: { state: DorkIconState; size?: number; surface?: string }) {
  const c = useColors();
  const reduced = useReducedMotion();
  const label = DORK_ICON_LABEL[state];
  const box = { width: size, height: size };
  if (state === "working" || state === "attention") {
    const color = state === "attention" ? ATTENTION : WORKING;
    const flap = { left: LOBE.left * size, top: LOBE.tops[1] * size, width: LOBE.width * size, height: LOBE.height * size, backgroundColor: color };
    return (
      <View accessibilityRole="image" accessibilityLabel={label} style={[box, s.clip]}>
        {STILL.map((still, i) => (
          <Animated.View
            key={i}
            style={[
              s.lobe,
              flap,
              reduced ? still : { animationName: flapCycle, animationDuration: CYCLE_MS, animationDelay: -(i * CYCLE_MS) / 4, animationIterationCount: "infinite", animationTimingFunction: "linear" },
            ]}
          />
        ))}
      </View>
    );
  }
  if (state === "asleep") {
    return (
      <View accessibilityRole="image" accessibilityLabel={label} style={box}>
        <View style={[StyleSheet.absoluteFill, s.dim]}>
          <Lobes size={size} color={c.muted} />
        </View>
        <Lobes size={size} color={surface ?? c.background} inset={0.9} />
      </View>
    );
  }
  return (
    <View accessibilityRole="image" accessibilityLabel={label} style={[box, state === "awake" && s.grey]}>
      <Lobes size={size} color={state === "awake" ? c.text : c.danger} />
    </View>
  );
}

const s = StyleSheet.create({
  lobe: { position: "absolute", borderRadius: "50%" },
  clip: { overflow: "hidden" },
  grey: { opacity: 0.32 },
  dot: { width: 7, height: 7, borderRadius: 3.5 },
  dim: { opacity: 0.7 },
});

/** A finished turn the owner has not opened yet: a small dot at the end of a chat's row, beside its pull requests (the desktop's). */
export function UnreadDot() {
  const c = useColors();
  return <View accessibilityRole="image" accessibilityLabel="Unread" style={[s.dot, { backgroundColor: c.text }]} />;
}

import type { DorkState } from "@dorks/shared";
import { StyleSheet, View } from "react-native";
import Animated, { cubicBezier, css, useReducedMotion } from "react-native-reanimated";
import { useColors } from "@/lib/theme";

// The desktop's dork status mark (apps/web/src/components/DorkIcon.tsx) drawn with views: three stacked lobes, one flat colour.
// The mark is the union of three ellipses (160 by 80 in a 206.186 box, 60 apart), so overlapping views draw it exactly.

export type DorkIconState = "working" | "unread" | "awake" | "asleep" | "attention" | "asking" | "error";

export const DORK_ICON_LABEL: Record<DorkIconState, string> = {
  attention: "Needs attention",
  asking: "Needs attention, still working",
  working: "Working",
  unread: "Unread",
  awake: "Awake",
  error: "Error",
  asleep: "Asleep",
};

/** The mark each lifecycle state shows when nothing else (attention, unread) takes over. */
const BY_STATE: Partial<Record<DorkState, DorkIconState>> = { creating: "working", waking: "working", working: "working", idle: "awake", error: "error" };

/** Attention first (moving while the turn still runs), then movement, then an unread finished turn on an awake or sleeping dork (the desktop's rule). */
export function dorkIconState(state: DorkState | undefined, opts: { attention?: boolean; unread?: boolean } = {}): DorkIconState {
  const base = (state && BY_STATE[state]) ?? "asleep";
  if (opts.attention) return base === "working" ? "asking" : "attention";
  if (opts.unread && (base === "awake" || base === "asleep")) return "unread";
  return base;
}

const BOX = 206.186;
const PAD = 3.093;
const LOBE = { left: (20 + PAD) / BOX, width: 160 / BOX, height: 80 / BOX, tops: [PAD / BOX, (60 + PAD) / BOX, (120 + PAD) / BOX] };
/** Blue means only unread; yellow means only that the dork needs the owner's answer. */
const UNREAD = "#0e6fff";
const ATTENTION = "#ffb000";
const STILL_COLOR: Partial<Record<DorkIconState, string>> = { unread: UNREAD, attention: ATTENTION };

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
 * The status mark beside a chat. Working: light grey with moving flaps; asking: amber with moving flaps (it needs the owner's answer
 * while its turn still runs); attention: still amber (it stopped for the owner); unread: still blue (a finished turn not opened yet);
 * awake: still light grey (it takes the next message); asleep: the outline in muted grey; error: red. `surface` is the fill behind the mark, which
 * the asleep outline's inside takes.
 */
export function DorkIcon({ state, size = 16, surface }: { state: DorkIconState; size?: number; surface?: string }) {
  const c = useColors();
  const reduced = useReducedMotion();
  const label = DORK_ICON_LABEL[state];
  const box = { width: size, height: size };
  if (state === "working" || state === "asking") {
    const color = state === "asking" ? ATTENTION : c.text;
    const flap = { left: LOBE.left * size, top: LOBE.tops[1] * size, width: LOBE.width * size, height: LOBE.height * size, backgroundColor: color };
    return (
      <View accessibilityRole="image" accessibilityLabel={label} style={[box, s.clip, state === "working" && s.grey]}>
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
      <Lobes size={size} color={STILL_COLOR[state] ?? (state === "awake" ? c.text : c.danger)} />
    </View>
  );
}

const s = StyleSheet.create({
  lobe: { position: "absolute", borderRadius: "50%" },
  clip: { overflow: "hidden" },
  grey: { opacity: 0.32 },
  dim: { opacity: 0.7 },
});

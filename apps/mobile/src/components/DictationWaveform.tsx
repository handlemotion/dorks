import { useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { useAnimatedProps, useAnimatedStyle, useFrameCallback, useReducedMotion, useSharedValue, type SharedValue } from "react-native-reanimated";
import Svg, { Defs, LinearGradient, Path, Stop } from "react-native-svg";
import { useColors } from "@/lib/theme";

const AnimatedPath = Animated.createAnimatedComponent(Path);

const HEIGHT = 28;
/** One bar every 5pt: a 3pt bar and a 2pt gap. */
const STEP = 5;
const BAR = 3;
/** Bars heard a second (pcmLevels: one for each 50 ms). */
const RATE = 20;
/** Bars kept waiting, so the row slides evenly although the microphone hands them over in bursts. */
const BUFFER = 3;
/** How far the oldest bars fade out at the left edge. */
const FADE = 28;

/**
 * What the microphone hears, sliding right to left across the width it is given: the newest moment at the right edge, a bar as tall
 * as the moment was loud, a dot where it was silent and where nothing has been heard yet. It runs on the UI thread, so nothing
 * re-renders. With Reduce Motion it is a level meter that stays in place.
 */
export function DictationWaveform({ levels }: { levels: SharedValue<number[]> }) {
  const still = useReducedMotion();
  return (
    <View style={s.root} accessible accessibilityRole="image" accessibilityLabel="Listening">
      {still ? <Meter levels={levels} /> : <Bars levels={levels} />}
    </View>
  );
}

function Bars({ levels }: { levels: SharedValue<number[]> }) {
  const c = useColors();
  const [width, setWidth] = useState(0);
  /** How many bars have slid in, with the fraction of the one on its way. */
  const slid = useSharedValue(0);
  useFrameCallback(({ timeSincePreviousFrame }) => {
    const waiting = levels.get().length - slid.get();
    // Faster with more waiting, slower with less: the row neither falls behind nor stops short.
    const bars = ((timeSincePreviousFrame ?? 0) / 1000) * RATE * Math.min(4, waiting / BUFFER);
    if (waiting > 0) slid.set(slid.get() + Math.min(waiting, bars));
  });
  const path = useAnimatedProps(() => {
    const heard = levels.get();
    const at = slid.get();
    const newest = Math.ceil(at) - 1;
    const right = width - BAR / 2 + (newest + 1 - at) * STEP;
    let d = "";
    for (let i = 0; right - i * STEP > -BAR; i++) {
      const tall = Math.max(0.01, (heard[newest - i] ?? 0) * (HEIGHT - BAR));
      const x = (right - i * STEP).toFixed(2);
      d += `M${x} ${(HEIGHT / 2 - tall / 2).toFixed(2)}V${(HEIGHT / 2 + tall / 2).toFixed(2)}`;
    }
    return { d };
  });
  return (
    <View style={s.fill} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      {width > 0 && (
        <Svg width={width} height={HEIGHT}>
          <Defs>
            <LinearGradient id="dictation-ink" gradientUnits="userSpaceOnUse" x1={0} y1={0} x2={FADE} y2={0}>
              <Stop offset="0" stopColor={c.text} stopOpacity={0} />
              <Stop offset="1" stopColor={c.text} stopOpacity={1} />
            </LinearGradient>
          </Defs>
          <AnimatedPath animatedProps={path} stroke="url(#dictation-ink)" strokeWidth={BAR} strokeLinecap="round" fill="none" />
        </Svg>
      )}
    </View>
  );
}

function Meter({ levels }: { levels: SharedValue<number[]> }) {
  const c = useColors();
  const fill = useAnimatedStyle(() => ({ width: `${Math.round((levels.get().at(-1) ?? 0) * 10) * 10}%` as const }));
  return (
    <View style={[s.track, { backgroundColor: c.selected }]}>
      <Animated.View style={[s.level, { backgroundColor: c.text }, fill]} />
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, minWidth: 0, height: HEIGHT, justifyContent: "center", overflow: "hidden" },
  fill: { height: HEIGHT },
  track: { height: 6, borderRadius: 3, overflow: "hidden" },
  level: { height: 6, borderRadius: 3 },
});

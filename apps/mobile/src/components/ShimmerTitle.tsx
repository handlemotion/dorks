import { useEffect, useState } from "react";
import { AppState, type StyleProp, StyleSheet, Text, type TextStyle, View, type ViewStyle } from "react-native";
import Animated, { cancelAnimation, Easing, interpolate, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withSequence, withTiming } from "react-native-reanimated";

/** Matches desktop ShimmerTitle's sweep duration (12.8s / 8 sweeps = 1.6s per sweep). */
const SWEEP_MS = 1600;

/** Stable per-id starting phase in [0, 1) so working rows do not shimmer in lockstep. */
function phaseOf(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (Math.imul(h, 31) + id.charCodeAt(i)) | 0;
  return (Math.abs(h) % 1000) / 1000;
}

/**
 * A working chat's title in native lists (mirrors desktop apps/web/src/components/ShimmerTitle.tsx):
 * renders a soft light band matched to the row's background (`veilRgb`, e.g. `"241,242,241"`) sweeping left-to-right across the text
 * on the UI thread, leaving the surrounding row background untouched. Pauses when off-screen, inactive, or Reduce Motion is on.
 */
export function ShimmerTitle({
  id,
  text,
  working,
  veilRgb,
  visible = true,
  style,
  containerStyle,
}: {
  id: string;
  text: string;
  working: boolean;
  /** Row background RGB triplet (`"r,g,b"`) so the sweeping veil softens only the glyphs, never the row surface. */
  veilRgb: string;
  /** Pauses the animation while its parent surface (e.g. LeftSidebar) is closed. */
  visible?: boolean;
  style?: StyleProp<TextStyle>;
  containerStyle?: StyleProp<ViewStyle>;
}) {
  const reducedMotion = useReducedMotion();
  const [appActive, setAppActive] = useState(() => AppState.currentState === "active");
  const [width, setWidth] = useState(0);

  useEffect(() => {
    if (!working) return;
    const sub = AppState.addEventListener("change", (next) => setAppActive(next === "active"));
    return () => sub.remove();
  }, [working]);

  const animate = working && visible && appActive && !reducedMotion && width > 0;
  const progress = useSharedValue(0);

  useEffect(() => {
    if (!animate) {
      cancelAnimation(progress);
      return;
    }
    const start = phaseOf(id);
    const firstMs = Math.max(16, Math.round((1 - start) * SWEEP_MS));
    progress.set(start);
    progress.set(
      withSequence(
        withTiming(1, { duration: firstMs, easing: Easing.linear }),
        withRepeat(withSequence(withTiming(0, { duration: 0 }), withTiming(1, { duration: SWEEP_MS, easing: Easing.linear })), -1, false),
      ),
    );
    return () => {
      cancelAnimation(progress);
    };
  }, [animate, id, progress]);

  const bandWidth = Math.max(88, Math.round(width * 0.58));
  const bandStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: interpolate(progress.get(), [0, 1], [-bandWidth, width]) }],
  }));

  if (!working) {
    return (
      <Text numberOfLines={1} style={style}>
        {text}
      </Text>
    );
  }

  const veil = (opacity: number) => `rgba(${veilRgb},${opacity})`;
  return (
    <View style={[s.wrap, containerStyle]} onLayout={(e) => setWidth(Math.round(e.nativeEvent.layout.width))}>
      <Text numberOfLines={1} style={[style, s.text]}>
        {text}
      </Text>
      {animate && (
        <Animated.View pointerEvents="none" style={[s.band, { width: bandWidth }, bandStyle]}>
          <View
            style={[
              StyleSheet.absoluteFill,
              {
                experimental_backgroundImage: `linear-gradient(90deg, ${veil(0)} 0%, ${veil(0.76)} 42%, ${veil(0.76)} 58%, ${veil(0)} 100%)`,
              },
            ]}
          />
        </Animated.View>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { flex: 1, minWidth: 0, overflow: "hidden", justifyContent: "center" },
  text: { flex: 0, width: "100%" },
  band: { position: "absolute", top: 0, bottom: 0, left: 0 },
});

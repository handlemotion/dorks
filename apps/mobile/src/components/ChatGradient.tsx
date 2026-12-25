import { useEffect, useState } from "react";
import { AppState, StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, { cancelAnimation, Easing, interpolate, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withTiming } from "react-native-reanimated";
import Svg, { Defs, Ellipse, LinearGradient, RadialGradient, Rect, Stop } from "react-native-svg";
import { useIsDark } from "@/lib/theme";

const DRIFT_EASING = Easing.inOut(Easing.sin);

/**
 * Top-anchored atmospheric gradient for the main island:
 * - Static vertical base wash fading cleanly into the island canvas (`#f1f2f1` / `#0a0a0a`) by ~54% height.
 * - Two overlapping radial light pools (mint top-left, soft aqua-sky top-right) that drift gently on the UI thread.
 * - Respects system Reduce Motion and pauses ambient loops while the app is inactive.
 */
export function ChatGradient() {
  const dark = useIsDark();
  const reducedMotion = useReducedMotion();
  const { width, height } = useWindowDimensions();
  const [active, setActive] = useState(() => AppState.currentState === "active");

  useEffect(() => {
    const sub = AppState.addEventListener("change", (next) => setActive(next === "active"));
    return () => sub.remove();
  }, []);

  const mintPhase = useSharedValue(0);
  const skyPhase = useSharedValue(0);

  useEffect(() => {
    if (reducedMotion || !active) {
      cancelAnimation(mintPhase);
      cancelAnimation(skyPhase);
      return;
    }
    mintPhase.set(withRepeat(withTiming(1, { duration: 13000, easing: DRIFT_EASING }), -1, true));
    skyPhase.set(withRepeat(withTiming(1, { duration: 17000, easing: DRIFT_EASING }), -1, true));
    return () => {
      cancelAnimation(mintPhase);
      cancelAnimation(skyPhase);
    };
  }, [reducedMotion, active, mintPhase, skyPhase]);

  const orbW = Math.round(width * 0.98);
  const orbH = Math.round(Math.min(height * 0.54, 480));

  const mintStyle = useAnimatedStyle(() => {
    const p = mintPhase.get();
    return {
      opacity: interpolate(p, [0, 1], [0.85, 1]),
      transform: [{ translateX: interpolate(p, [0, 1], [-10, 22]) }, { translateY: interpolate(p, [0, 1], [-6, 12]) }, { scale: interpolate(p, [0, 1], [0.96, 1.06]) }],
    };
  });

  const skyStyle = useAnimatedStyle(() => {
    const p = skyPhase.get();
    return {
      opacity: interpolate(p, [0, 1], [0.82, 1]),
      transform: [{ translateX: interpolate(p, [0, 1], [12, -20]) }, { translateY: interpolate(p, [0, 1], [8, -10]) }, { scale: interpolate(p, [0, 1], [1.05, 0.96]) }],
    };
  });

  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, s.root]}>
      <Svg width="100%" height="100%" preserveAspectRatio="none" viewBox="0 0 100 100">
        <Defs>
          <LinearGradient id="chat-top-wash" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={dark ? "#0e2d24" : "#c8f0da"} />
            <Stop offset="0.18" stopColor={dark ? "#0c201c" : "#d8f3e6"} />
            <Stop offset="0.36" stopColor={dark ? "#0b1412" : "#e8f4ef"} />
            <Stop offset="0.54" stopColor={dark ? "#0a0a0a" : "#f1f2f1"} />
            <Stop offset="1" stopColor={dark ? "#0a0a0a" : "#f1f2f1"} />
          </LinearGradient>
        </Defs>
        <Rect x={0} y={0} width={100} height={100} fill="url(#chat-top-wash)" />
      </Svg>

      <Animated.View style={[s.orb, { width: orbW, height: orbH, left: -orbW * 0.24, top: -orbH * 0.34 }, mintStyle]}>
        <Svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none">
          <Defs>
            <RadialGradient id="chat-mint-orb" cx="50%" cy="50%" r="50%">
              <Stop offset="0" stopColor={dark ? "#22945c" : "#92e8ae"} stopOpacity={dark ? 0.38 : 0.72} />
              <Stop offset="0.38" stopColor={dark ? "#166240" : "#b2efc6"} stopOpacity={dark ? 0.18 : 0.38} />
              <Stop offset="0.7" stopColor={dark ? "#10382a" : "#cdf5dc"} stopOpacity={dark ? 0.04 : 0.09} />
              <Stop offset="1" stopColor={dark ? "#0a0a0a" : "#f1f2f1"} stopOpacity={0} />
            </RadialGradient>
          </Defs>
          <Ellipse cx={50} cy={50} rx={50} ry={50} fill="url(#chat-mint-orb)" />
        </Svg>
      </Animated.View>

      <Animated.View style={[s.orb, { width: orbW, height: orbH, right: -orbW * 0.28, top: -orbH * 0.28 }, skyStyle]}>
        <Svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none">
          <Defs>
            <RadialGradient id="chat-sky-orb" cx="50%" cy="50%" r="50%">
              <Stop offset="0" stopColor={dark ? "#247aa8" : "#9cd8f8"} stopOpacity={dark ? 0.36 : 0.72} />
              <Stop offset="0.38" stopColor={dark ? "#185276" : "#b8e5fa"} stopOpacity={dark ? 0.16 : 0.38} />
              <Stop offset="0.7" stopColor={dark ? "#102e44" : "#d4eefc"} stopOpacity={dark ? 0.04 : 0.09} />
              <Stop offset="1" stopColor={dark ? "#0a0a0a" : "#f1f2f1"} stopOpacity={0} />
            </RadialGradient>
          </Defs>
          <Ellipse cx={50} cy={50} rx={50} ry={50} fill="url(#chat-sky-orb)" />
        </Svg>
      </Animated.View>
    </View>
  );
}

const s = StyleSheet.create({
  root: { overflow: "hidden" },
  orb: { position: "absolute" },
});

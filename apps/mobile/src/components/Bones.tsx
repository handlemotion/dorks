import { useEffect } from "react";
import { StyleSheet, View, type DimensionValue } from "react-native";
import Reanimated, { cancelAnimation, Easing, ReduceMotion, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from "react-native-reanimated";
import { radius, useColors } from "@/lib/theme";

/**
 * Placeholder rows shaped like the inbox (a face, a name, a line of preview), drawn while it loads instead of a spinner. The web
 * thread's skeletons come from skullet, which measures the DOM; native views draw these in its fill and pulse.
 */
export function DorkRowsSkeleton({ rows = 4 }: { rows?: number }) {
  const c = useColors();
  const pulse = useSharedValue(1);
  useEffect(() => {
    pulse.value = withRepeat(withTiming(0.45, { duration: 1200, easing: Easing.inOut(Easing.quad), reduceMotion: ReduceMotion.System }), -1, true);
    return () => cancelAnimation(pulse);
  }, [pulse]);
  const fade = useAnimatedStyle(() => ({ opacity: pulse.value }));
  const widths: DimensionValue[] = ["62%", "48%", "71%", "40%", "56%", "66%"];
  return (
    <Reanimated.View accessibilityLabel="Loading dorks" accessibilityRole="progressbar" style={fade}>
      {Array.from({ length: rows }, (_, n) => (
        <View key={n} style={s.row}>
          <View style={[s.face, { backgroundColor: c.selected }]} />
          <View style={s.text}>
            <View style={[s.bar, { width: "38%", backgroundColor: c.selected }]} />
            <View style={[s.bar, { width: widths[n % widths.length], backgroundColor: c.selected }]} />
          </View>
        </View>
      ))}
    </Reanimated.View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 76, paddingLeft: 22 },
  face: { width: 52, height: 52, borderRadius: 26 },
  text: { flex: 1, gap: 8 },
  bar: { height: 12, borderRadius: radius.control },
});

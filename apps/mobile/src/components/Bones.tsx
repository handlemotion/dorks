import { useEffect } from "react";
import { StyleSheet, View, type DimensionValue } from "react-native";
import Reanimated, { cancelAnimation, Easing, ReduceMotion, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from "react-native-reanimated";
import { radius, useColors } from "@/lib/theme";

/**
 * Placeholder rows shaped like the chat list (a mark, then a title), drawn while it loads instead of a spinner. The web thread's
 * skeletons come from skullet, which measures the DOM; native views draw these in its fill and pulse.
 */
export function ChatRowsSkeleton({ rows = 5 }: { rows?: number }) {
  const c = useColors();
  const pulse = useSharedValue(1);
  useEffect(() => {
    pulse.value = withRepeat(withTiming(0.45, { duration: 1200, easing: Easing.inOut(Easing.quad), reduceMotion: ReduceMotion.System }), -1, true);
    return () => cancelAnimation(pulse);
  }, [pulse]);
  const fade = useAnimatedStyle(() => ({ opacity: pulse.value }));
  const widths: DimensionValue[] = ["62%", "48%", "71%", "40%", "56%", "66%"];
  return (
    <Reanimated.View accessibilityLabel="Loading chats" accessibilityRole="progressbar" style={[s.group, fade]}>
      <View style={s.head}>
        <View style={[s.bar, s.label, { backgroundColor: c.selected }]} />
      </View>
      {Array.from({ length: rows }, (_, n) => (
        <View key={n} style={s.row}>
          <View style={[s.mark, { backgroundColor: c.selected }]} />
          <View style={[s.bar, { width: widths[n % widths.length], backgroundColor: c.selected }]} />
        </View>
      ))}
    </Reanimated.View>
  );
}

const s = StyleSheet.create({
  group: { gap: 2 },
  head: { height: 30, paddingLeft: 10, justifyContent: "center" },
  label: { width: 84, height: 10 },
  row: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 44, paddingHorizontal: 10 },
  mark: { width: 18, height: 18, borderRadius: radius.control, marginHorizontal: 2 },
  bar: { height: 12, borderRadius: radius.control },
});

import * as Haptics from "expo-haptics";
import Check from "lucide-react-native/icons/check";
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { Icon } from "@/components/Icon";
import { radius, useColors } from "@/lib/theme";

const SPRING = { damping: 24, stiffness: 260 };
/** Past this share of the row, or flung this fast, letting go archives. */
const ARM = 0.4;
const FLING = 900;

/**
 * A chat row that archives (desktop's Mark done) when swiped either way: the done mark shows on the side it uncovers, a tick
 * as the swipe crosses the line, and the row slides off before it leaves the list. Horizontal only, so the list still scrolls.
 */
export function SwipeToArchive({ label, onArchive, children }: { label: string; onArchive: () => void; children: ReactNode }) {
  const c = useColors();
  const x = useSharedValue(0);
  const width = useSharedValue(0);
  const armed = useSharedValue(false);
  const tick = () => void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);

  const pan = usePanGesture({
    activeOffsetX: [-12, 12],
    failOffsetY: [-10, 10],
    onUpdate: (e) => {
      "worklet";
      x.value = e.translationX;
      const past = Math.abs(e.translationX) > width.value * ARM;
      if (past !== armed.value) {
        armed.value = past;
        if (past) scheduleOnRN(tick);
      }
    },
    onDeactivate: (e) => {
      "worklet";
      const flung = Math.abs(e.velocityX) > FLING && Math.sign(e.velocityX) === Math.sign(x.value) && Math.abs(x.value) > 40;
      if (armed.value || flung) {
        const to = Math.sign(x.value) * width.value;
        x.value = withTiming(to, { duration: 180 }, (finished) => {
          if (finished) scheduleOnRN(onArchive);
        });
      } else x.value = withSpring(0, SPRING);
      armed.value = false;
    },
  });

  const row = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));
  const left = useAnimatedStyle(() => ({ opacity: x.value > 0 ? 1 : 0 }));
  const right = useAnimatedStyle(() => ({ opacity: x.value < 0 ? 1 : 0 }));
  const done = useAnimatedStyle(() => ({ opacity: Math.min(1, Math.abs(x.value) / (width.value * ARM || 1)) }));

  return (
    <View
      onLayout={(e) => (width.value = e.nativeEvent.layout.width)}
      accessibilityActions={[{ name: "archive", label: "Mark done" }]}
      onAccessibilityAction={(e) => e.nativeEvent.actionName === "archive" && onArchive()}
      accessibilityHint={`Swipe to mark ${label} done`}
    >
      <Animated.View style={[StyleSheet.absoluteFill, s.under, { backgroundColor: c.brand }, done]}>
        <Animated.View style={left}>
          <Icon icon={Check} size={18} color={c.onBrand} label="Mark done" />
        </Animated.View>
        <Animated.View style={right}>
          <Icon icon={Check} size={18} color={c.onBrand} />
        </Animated.View>
      </Animated.View>
      <GestureDetector gesture={pan}>
        <Animated.View style={[{ backgroundColor: c.background, borderRadius: radius.control }, row]}>{children}</Animated.View>
      </GestureDetector>
    </View>
  );
}

const s = StyleSheet.create({
  under: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 20, borderRadius: radius.control },
});

import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { useKeyboardHandler } from "react-native-keyboard-controller";
import Reanimated, { useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

/** The composer's clearance over the home indicator: the bottom inset less what the indicator itself leaves free. */
const INDICATOR_SLACK = 16;

/**
 * A chat page that rides the system keyboard so the transcript ends above the composer. The page fills the screen to its bottom
 * edge, so the lift is the keyboard's height less the space under the page, frame by frame as a transform (in step with the
 * keyboard, on the UI thread). The same height comes back as top padding once the keyboard settles, and leaves as it starts to
 * close, so the page is never laid out mid-animation. Below the composer the home indicator's inset is filled with the page's own
 * colour (the bundled thread is whiter than the native page) and trimmed so the composer sits just above the indicator.
 */
export function ChatPage({ children, background }: { children: ReactNode; background?: string }) {
  const { bottom } = useSafeAreaInsets();
  const below = Math.max(bottom - INDICATOR_SLACK, 0);
  const lift = useSharedValue(0);
  const padding = useSharedValue(0);
  useKeyboardHandler(
    {
      onStart: (e) => {
        "worklet";
        if (e.height === 0) padding.value = 0;
      },
      onMove: (e) => {
        "worklet";
        lift.value = Math.max(e.height - below, 0);
      },
      onInteractive: (e) => {
        "worklet";
        padding.value = 0;
        lift.value = Math.max(e.height - below, 0);
      },
      onEnd: (e) => {
        "worklet";
        lift.value = Math.max(e.height - below, 0);
        padding.value = lift.value;
      },
    },
    [below],
  );
  const ride = useAnimatedStyle(() => ({ paddingTop: padding.value, transform: [{ translateY: -lift.value }] }));
  return (
    <View style={[s.page, { backgroundColor: background, paddingBottom: below }]}>
      <Reanimated.View style={[s.fill, ride]}>{children}</Reanimated.View>
    </View>
  );
}

const s = StyleSheet.create({ page: { flex: 1, overflow: "hidden" }, fill: { flex: 1 } });

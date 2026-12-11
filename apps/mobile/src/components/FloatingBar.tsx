import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { GLASS_CIRCLE } from "@/components/Glass";
import { useMessageMenu } from "@/lib/messageMenu";

/** The row of floating controls: the status bar, then a 44pt row with 6pt above and below it. */
export const BAR_ROW = GLASS_CIRCLE + 12;

/** How far content must start below the screen's top to clear the floating bar. */
export function useBarInset() {
  return useSafeAreaInsets().top + BAR_ROW;
}

/**
 * The top of a page with no bar: glass circles at either edge and an optional centre piece, floating over content that scrolls under
 * them. Muse's and Grok's iPhone chrome. Lay it over the page last, so it draws on top. Nothing is painted behind it: the thread under it
 * draws iOS's soft scroll edge itself (apps/web/src/phone/edges.tsx), a progressive blur that keeps the content's colours.
 */
export function FloatingBar({ left, center, right }: { left?: ReactNode; center?: ReactNode; right?: ReactNode }) {
  const { top } = useSafeAreaInsets();
  // A message's focus menu covers the thread: the bar fades so the thread's blur reaches the screen's edge.
  const menu = useMessageMenu();
  return (
    <Animated.View
      pointerEvents={menu ? "none" : "box-none"}
      accessibilityElementsHidden={menu}
      importantForAccessibility={menu ? "no-hide-descendants" : "auto"}
      style={[s.bar, s.fade, { paddingTop: top + 6, opacity: menu ? 0 : 1 }]}
    >
      <View pointerEvents="box-none" style={s.side}>
        {left}
      </View>
      <View pointerEvents="box-none" style={[s.center, { top: top + 6 }]}>
        {center}
      </View>
      <View pointerEvents="box-none" style={[s.side, s.end]}>
        {right}
      </View>
    </Animated.View>
  );
}

const s = StyleSheet.create({
  bar: { position: "absolute", top: 0, left: 0, right: 0, flexDirection: "row", alignItems: "center", paddingHorizontal: 12 },
  side: { flex: 1, flexDirection: "row", alignItems: "center", gap: 8, minHeight: GLASS_CIRCLE },
  end: { justifyContent: "flex-end" },
  fade: { transitionProperty: "opacity", transitionDuration: 180, transitionTimingFunction: "ease-out" } as object,
  // The centre is laid out across the whole row so it stays centred on the screen whatever the sides hold; 64pt each side keeps it off
  // the circles.
  center: { position: "absolute", left: 64, right: 64, height: GLASS_CIRCLE, alignItems: "center", justifyContent: "center" },
});

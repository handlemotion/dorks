import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { EdgeFade, GLASS_CIRCLE } from "@/components/Glass";

/** The row of floating controls: the status bar, then a 44pt row with 6pt above and below it. */
export const BAR_ROW = GLASS_CIRCLE + 12;

/** How far content must start below the screen's top to clear the floating bar. */
export function useBarInset() {
  return useSafeAreaInsets().top + BAR_ROW;
}

/**
 * The top of a page with no bar: glass circles at either edge and an optional centre piece, floating over content that scrolls under
 * them and fades out at the edge (EdgeFade). Muse's and Grok's iPhone chrome. Lay it over the page last, so it draws on top.
 */
export function FloatingBar({ left, center, right, fade }: { left?: ReactNode; center?: ReactNode; right?: ReactNode; fade?: string }) {
  const { top } = useSafeAreaInsets();
  return (
    <>
      <EdgeFade edge="top" height={top + BAR_ROW + 14} color={fade} />
      <View pointerEvents="box-none" style={[s.bar, { paddingTop: top + 6 }]}>
        <View pointerEvents="box-none" style={s.side}>
          {left}
        </View>
        <View pointerEvents="box-none" style={[s.center, { top: top + 6 }]}>
          {center}
        </View>
        <View pointerEvents="box-none" style={[s.side, s.end]}>
          {right}
        </View>
      </View>
    </>
  );
}

const s = StyleSheet.create({
  bar: { position: "absolute", top: 0, left: 0, right: 0, flexDirection: "row", alignItems: "center", paddingHorizontal: 12 },
  side: { flex: 1, flexDirection: "row", alignItems: "center", gap: 8, minHeight: GLASS_CIRCLE },
  end: { justifyContent: "flex-end" },
  // The centre is laid out across the whole row so it stays centred on the screen whatever the sides hold; 64pt each side keeps it off
  // the circles.
  center: { position: "absolute", left: 64, right: 64, height: GLASS_CIRCLE, alignItems: "center", justifyContent: "center" },
});

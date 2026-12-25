import { StyleSheet, Text, View } from "react-native";
import { PressableScale } from "@/components/HeaderChrome";
import { Icon } from "@/components/Icon";
import { X } from "@/components/icons";
import { useColors, useIsDark } from "@/lib/theme";

const CLOSE_SIZE = 34;

/**
 * Unified top bar rendered INSIDE the root ScrollView of every native `formSheet` (below the system grabber).
 * Keeping it inside the root ScrollView lets react-native-screens coerce the ScrollView to the exact sheet frame
 * without ever colliding with or overlapping the header on iOS 26.
 */
export function SheetHeader({ title, titleColor, onClose, closeLabel = "Close" }: { title: string; titleColor?: string; onClose?: () => void; closeLabel?: string }) {
  const c = useColors();
  const dark = useIsDark();
  return (
    <View style={s.header}>
      <View style={s.spacer} />
      <Text numberOfLines={1} style={[s.title, { color: titleColor ?? c.text }]}>
        {title}
      </Text>
      {onClose ? (
        <PressableScale
          onPress={onClose}
          hitSlop={10}
          accessibilityLabel={closeLabel}
          style={[
            s.closeBtn,
            {
              backgroundColor: dark ? "#1c1c1e" : "#ffffff",
              borderColor: dark ? "rgba(255,255,255,0.1)" : "rgba(0,0,0,0.07)",
            },
          ]}
        >
          <Icon icon={X} size={16} color={c.text} />
        </PressableScale>
      ) : (
        <View style={s.spacer} />
      )}
    </View>
  );
}

const s = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingTop: 22,
    paddingBottom: 14,
    gap: 10,
  },
  spacer: { width: CLOSE_SIZE, height: CLOSE_SIZE },
  title: {
    flex: 1,
    fontSize: 17,
    lineHeight: 22,
    fontWeight: "500",
    textAlign: "center",
    letterSpacing: -0.2,
  },
  closeBtn: {
    width: CLOSE_SIZE,
    height: CLOSE_SIZE,
    borderRadius: CLOSE_SIZE / 2,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
  },
});

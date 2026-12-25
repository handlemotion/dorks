import * as Haptics from "expo-haptics";
import { StyleSheet, View } from "react-native";
import Svg, { Circle, Path, Rect } from "react-native-svg";
import { PressableScale } from "@/components/HeaderChrome";
import { useColors, useIsDark } from "@/lib/theme";

export type ChatTabKind = "chat" | "prs" | "artifacts" | "changes" | "workers" | "details";

export type ChatTabItem = {
  id: ChatTabKind;
  label: string;
  panelKey?: string;
};

export const BOTTOM_TABS_HEIGHT = 48;

/**
 * 4-tab bottom bar tucked under the composer (hidden when the keyboard is focused):
 * - Selected tab: solid white pill (charcoal in dark mode) with a filled icon.
 * - Unselected tab: no fill and a clean outline icon.
 */
export function ChatBottomTabs({ tabs, activeId, onSelect }: { tabs: ChatTabItem[]; activeId: ChatTabKind; onSelect: (tab: ChatTabItem, index: number) => void }) {
  const c = useColors();
  const dark = useIsDark();
  const activeFill = dark ? "#1c1c1e" : "#ffffff";

  return (
    <View style={s.bar} accessibilityRole="tablist">
      {tabs.map((tab, index) => {
        const active = tab.id === activeId;
        return (
          <PressableScale
            key={tab.id}
            accessibilityRole="tab"
            accessibilityLabel={tab.label}
            accessibilityState={{ selected: active }}
            onPress={() => {
              if (!active) void Haptics.selectionAsync();
              onSelect(tab, index);
            }}
            style={[s.tab, active && { backgroundColor: activeFill, borderWidth: StyleSheet.hairlineWidth, borderColor: c.border }]}
          >
            <TabGlyph kind={tab.id} filled={active} color={active ? c.text : c.muted} />
          </PressableScale>
        );
      })}
    </View>
  );
}

function TabGlyph({ kind, filled, color }: { kind: ChatTabKind; filled: boolean; color: string }) {
  switch (kind) {
    case "chat":
      return filled ? (
        <Svg width={22} height={22} viewBox="0 0 24 24" fill="none">
          <Path d="M4 5.5A3.5 3.5 0 0 1 7.5 2h9A3.5 3.5 0 0 1 20 5.5v7A3.5 3.5 0 0 1 16.5 16H10l-4.2 3.6c-.65.55-1.8.09-1.8-.76V5.5Z" fill={color} />
        </Svg>
      ) : (
        <Svg width={22} height={22} viewBox="0 0 24 24" fill="none">
          <Path d="M4.5 6A3 3 0 0 1 7.5 3h9a3 3 0 0 1 3 3v6.5a3 3 0 0 1-3 3H10l-3.9 3.3c-.6.5-1.6.08-1.6-.7V6Z" stroke={color} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
        </Svg>
      );

    case "prs":
      return filled ? (
        <Svg width={22} height={22} viewBox="0 0 24 24" fill="none">
          <Circle cx={6.5} cy={6} r={3.2} fill={color} />
          <Circle cx={6.5} cy={18} r={3.2} fill={color} />
          <Circle cx={17.5} cy={18} r={3.2} fill={color} />
          <Path d="M6.5 8.5v7M17.5 15.5V10a3.5 3.5 0 0 0-3.5-3.5h-2.5" stroke={color} strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" />
          <Path d="m13.5 4-2.5 2.5L13.5 9" stroke={color} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />
        </Svg>
      ) : (
        <Svg width={22} height={22} viewBox="0 0 24 24" fill="none">
          <Circle cx={6.5} cy={6} r={2.5} stroke={color} strokeWidth={1.8} />
          <Circle cx={6.5} cy={18} r={2.5} stroke={color} strokeWidth={1.8} />
          <Circle cx={17.5} cy={18} r={2.5} stroke={color} strokeWidth={1.8} />
          <Path d="M6.5 8.5v7M17.5 15.5V10a3.5 3.5 0 0 0-3.5-3.5h-2.5m2-2.5L11 6.5 13.5 9" stroke={color} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
        </Svg>
      );

    case "artifacts":
      return filled ? (
        <Svg width={22} height={22} viewBox="0 0 24 24" fill="none">
          <Path d="M12 3 2.8 8.2 12 13.4l9.2-5.2L12 3Z" fill={color} />
          <Path d="M3.5 12.6 12 17.4l8.5-4.8" stroke={color} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />
          <Path d="M3.5 16.6 12 21.4l8.5-4.8" stroke={color} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />
        </Svg>
      ) : (
        <Svg width={22} height={22} viewBox="0 0 24 24" fill="none">
          <Path d="M12 3.5 3.2 8.5 12 13.5l8.8-5L12 3.5Z" stroke={color} strokeWidth={1.8} strokeLinejoin="round" />
          <Path d="M3.5 12.8 12 17.5l8.5-4.7M3.5 16.8 12 21.5l8.5-4.7" stroke={color} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
        </Svg>
      );

    case "changes":
      return filled ? (
        <Svg width={22} height={22} viewBox="0 0 24 24" fill="none">
          <Rect x={3} y={4.5} width={18} height={15} rx={3.5} fill={color} />
          <Path d="M10 9.5 7.5 12 10 14.5M14 9.5 16.5 12 14 14.5" stroke="#ffffff" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" />
        </Svg>
      ) : (
        <Svg width={22} height={22} viewBox="0 0 24 24" fill="none">
          <Rect x={3.5} y={5} width={17} height={14} rx={3} stroke={color} strokeWidth={1.8} />
          <Path d="M10 9.5 7.5 12 10 14.5M14 9.5 16.5 12 14 14.5" stroke={color} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
        </Svg>
      );

    case "workers":
      return filled ? (
        <Svg width={22} height={22} viewBox="0 0 24 24" fill="none">
          <Circle cx={9} cy={8.5} r={3.5} fill={color} />
          <Path d="M2.5 19.5c0-3.2 2.9-5.5 6.5-5.5s6.5 2.3 6.5 5.5" fill={color} />
          <Circle cx={16.5} cy={9.5} r={2.6} fill={color} opacity={0.75} />
          <Path d="M15.5 14.2c2.7.4 5 2.2 5 5.3h-3.6" fill={color} opacity={0.75} />
        </Svg>
      ) : (
        <Svg width={22} height={22} viewBox="0 0 24 24" fill="none">
          <Circle cx={9} cy={8.5} r={3} stroke={color} strokeWidth={1.8} />
          <Path d="M3 19c0-3 2.7-5 6-5s6 2 6 5" stroke={color} strokeWidth={1.8} strokeLinecap="round" />
          <Circle cx={16.5} cy={9.5} r={2.3} stroke={color} strokeWidth={1.8} />
          <Path d="M16 14.3c2.4.4 4.5 2 4.5 4.7" stroke={color} strokeWidth={1.8} strokeLinecap="round" />
        </Svg>
      );

    case "details":
      return filled ? (
        <Svg width={22} height={22} viewBox="0 0 24 24" fill="none">
          <Rect x={4} y={3.5} width={16} height={17} rx={3.5} fill={color} />
          <Path d="M8.5 9h7M8.5 13h7M8.5 17h4.5" stroke="#ffffff" strokeWidth={1.8} strokeLinecap="round" />
        </Svg>
      ) : (
        <Svg width={22} height={22} viewBox="0 0 24 24" fill="none">
          <Rect x={4.5} y={4} width={15} height={16} rx={3} stroke={color} strokeWidth={1.8} />
          <Path d="M8.5 9h7M8.5 13h7M8.5 17h4.5" stroke={color} strokeWidth={1.8} strokeLinecap="round" />
        </Svg>
      );
  }
}

const s = StyleSheet.create({
  bar: {
    height: BOTTOM_TABS_HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-around",
    paddingHorizontal: 16,
  },
  tab: {
    width: 64,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
  },
});

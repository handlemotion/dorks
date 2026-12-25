import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, { ReduceMotion, useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import Svg, { Circle, Path, Rect } from "react-native-svg";
import { scheduleOnRN } from "react-native-worklets";
import { useColors, useIsDark } from "@/lib/theme";

export type ChatTabKind = "chat" | "prs" | "artifacts" | "changes" | "workers" | "details";

export type ChatTabItem = {
  id: ChatTabKind;
  label: string;
  panelKey?: string;
};

export const BOTTOM_TABS_HEIGHT = 48;
const PILL_WIDTH = 64;
const PILL_SPRING = { duration: 240, dampingRatio: 1, reduceMotion: ReduceMotion.System } as const;

/**
 * 4-tab bottom bar tucked under the composer (hidden when the keyboard is focused):
 * - Selected tab: solid white pill (charcoal in dark mode) with a dark grey filled icon.
 * - Unselected tab: no fill and a clean outline icon.
 * - Supports both tapping and tap-and-drag scrubbing across tabs.
 */
export function ChatBottomTabs({ tabs, activeId, onSelect }: { tabs: ChatTabItem[]; activeId: ChatTabKind; onSelect: (tab: ChatTabItem, index: number) => void }) {
  const c = useColors();
  const dark = useIsDark();
  const activeFill = dark ? "#1c1c1e" : "#ffffff";
  const activeInk = dark ? "#D1D1D6" : "#3A3A3C";

  const activeIndex = Math.max(
    0,
    tabs.findIndex((t) => t.id === activeId),
  );
  const [barWidth, setBarWidth] = useState(0);
  const barWidthSV = useSharedValue(0);
  const pillX = useSharedValue(0);
  const lastIndexRef = useRef(activeIndex);
  lastIndexRef.current = activeIndex;

  const slotWidth = tabs.length > 0 && barWidth > 0 ? barWidth / tabs.length : 0;

  useEffect(() => {
    if (slotWidth <= 0) return;
    const target = activeIndex * slotWidth + (slotWidth - PILL_WIDTH) / 2;
    pillX.set(withSpring(target, PILL_SPRING));
  }, [activeIndex, slotWidth, pillX]);

  const selectByIndex = useCallback(
    (idx: number) => {
      if (idx === lastIndexRef.current) return;
      const tab = tabs[idx];
      if (!tab) return;
      lastIndexRef.current = idx;
      void Haptics.selectionAsync();
      onSelect(tab, idx);
    },
    [tabs, onSelect],
  );

  const count = tabs.length;
  const scrub = useMemo(
    () =>
      Gesture.Pan()
        .minDistance(4)
        .onBegin((e) => {
          "worklet";
          const w = barWidthSV.get();
          if (w <= 0 || count <= 0) return;
          const idx = Math.max(0, Math.min(count - 1, Math.floor((e.x / w) * count)));
          scheduleOnRN(selectByIndex, idx);
        })
        .onUpdate((e) => {
          "worklet";
          const w = barWidthSV.get();
          if (w <= 0 || count <= 0) return;
          const idx = Math.max(0, Math.min(count - 1, Math.floor((e.x / w) * count)));
          scheduleOnRN(selectByIndex, idx);
        }),
    [barWidthSV, count, selectByIndex],
  );

  const pillStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: pillX.get() }],
  }));

  return (
    <GestureDetector gesture={scrub}>
      <View
        style={s.bar}
        accessibilityRole="tablist"
        onLayout={(e) => {
          const w = e.nativeEvent.layout.width;
          setBarWidth(w);
          barWidthSV.set(w);
        }}
      >
        {slotWidth > 0 && <Animated.View pointerEvents="none" style={[s.pill, { backgroundColor: activeFill, borderColor: c.border }, pillStyle]} />}
        {tabs.map((tab, index) => {
          const active = tab.id === activeId;
          return (
            <Pressable key={tab.id} accessibilityRole="tab" accessibilityLabel={tab.label} accessibilityState={{ selected: active }} onPress={() => selectByIndex(index)} style={s.tab}>
              <TabGlyph kind={tab.id} filled={active} color={active ? activeInk : c.muted} cutout={activeFill} />
            </Pressable>
          );
        })}
      </View>
    </GestureDetector>
  );
}

function TabGlyph({ kind, filled, color, cutout }: { kind: ChatTabKind; filled: boolean; color: string; cutout: string }) {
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
          <Path d="M10 9.5 7.5 12 10 14.5M14 9.5 16.5 12 14 14.5" stroke={cutout} strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" />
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
          <Path d="M8.5 9h7M8.5 13h7M8.5 17h4.5" stroke={cutout} strokeWidth={1.8} strokeLinecap="round" />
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
    marginHorizontal: 16,
  },
  pill: {
    position: "absolute",
    left: 0,
    width: PILL_WIDTH,
    height: 40,
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
  },
  tab: {
    flex: 1,
    height: BOTTOM_TABS_HEIGHT,
    alignItems: "center",
    justifyContent: "center",
  },
});

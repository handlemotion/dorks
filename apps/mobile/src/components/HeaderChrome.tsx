import { BlurView } from "expo-blur";
import { useState, type ReactNode } from "react";
import { Pressable, type PressableProps, type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import Animated, { cubicBezier } from "react-native-reanimated";
import Svg, { Line } from "react-native-svg";
import { useColors, useIsDark } from "@/lib/theme";

const EASE_OUT = cubicBezier(0.23, 1, 0.32, 1);

/** Eevee's header button size (44pt circle) and header height below the status bar (60pt). */
export const HEADER_BUTTON = 44;
export const HEADER = 60;

/** Minimal 2-line navigation menu icon with a shorter bottom line. */
export function MenuTwoLines({ size = 20, color }: { size?: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none" accessible={false}>
      <Line x1="4" y1="8.5" x2="20" y2="8.5" stroke={color} strokeWidth="1.8" strokeLinecap="round" />
      <Line x1="4" y1="15.5" x2="14.5" y2="15.5" stroke={color} strokeWidth="1.8" strokeLinecap="round" />
    </Svg>
  );
}

/** A button that dips gently on touch-down (ported from handlemotion/eevee). */
export function PressableScale({
  children,
  style,
  containerStyle,
  disabled,
  ...props
}: Omit<PressableProps, "style" | "children"> & {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  containerStyle?: StyleProp<ViewStyle>;
}) {
  const [pressed, setPressed] = useState(false);
  return (
    <Pressable
      accessibilityRole="button"
      pressRetentionOffset={16}
      {...props}
      disabled={disabled}
      style={containerStyle}
      onPressIn={(e) => {
        setPressed(true);
        props.onPressIn?.(e);
      }}
      onPressOut={(e) => {
        setPressed(false);
        props.onPressOut?.(e);
      }}
    >
      <Animated.View
        style={[
          style,
          {
            transform: [{ scale: pressed ? 0.96 : 1 }],
            transitionProperty: "transform",
            transitionDuration: 130,
            transitionTimingFunction: EASE_OUT,
          } as object,
        ]}
      >
        {children}
      </Animated.View>
    </Pressable>
  );
}

/** 44pt circular header button: crisp solid white with a very slight hairline border (dark charcoal in dark mode). */
export function HeaderButton({ label, background, onPress, children }: { label: string; background?: string; onPress: () => void; children: ReactNode }) {
  const dark = useIsDark();
  const fill = background ?? (dark ? "#1c1c1e" : "#ffffff");
  const borderColor = dark ? "rgba(255,255,255,0.1)" : "rgba(0,0,0,0.07)";
  const circle = {
    width: HEADER_BUTTON,
    height: HEADER_BUTTON,
    alignItems: "center" as const,
    justifyContent: "center" as const,
    borderRadius: HEADER_BUTTON / 2,
    backgroundColor: fill,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor,
  };
  return (
    <PressableScale onPress={onPress} hitSlop={8} accessibilityLabel={label} style={circle}>
      {children}
    </PressableScale>
  );
}

/**
 * Soft top veil over the header: keeps the luminous top gradient shining through while softening
 * scrolled content behind the floating menu button and title.
 */
export function TopFade({ height, blur = false }: { height: number; blur?: boolean }) {
  const dark = useIsDark();
  const tint = (opacity: number) => (dark ? `rgba(14,45,36,${opacity})` : `rgba(200,240,218,${opacity})`);
  return (
    <View pointerEvents="none" style={{ position: "absolute", top: 0, left: 0, right: 0, height }}>
      {blur && <BlurView tint={dark ? "dark" : "light"} intensity={10} style={[StyleSheet.absoluteFill, { bottom: Math.round(height * 0.42) }]} />}
      <View
        style={[
          StyleSheet.absoluteFill,
          {
            experimental_backgroundImage: `linear-gradient(to bottom, ${tint(0.56)} 0%, ${tint(0.38)} 34%, ${tint(0.16)} 64%, ${tint(0)} 100%)`,
          },
        ]}
      />
    </View>
  );
}

/**
 * Soft bottom blur + fade veil behind the floating composer and bottom tabs.
 * Reaches 100% opaque island fill up to `solidHeight` (covering the tabs and the lower edge of the composer)
 * so scrolled messages never show as blurred smudges behind the tab bar.
 */
export function BottomFade({ height, solidHeight = 0 }: { height: number; solidHeight?: number }) {
  const c = useColors();
  const dark = useIsDark();
  const tint = (opacity: number) => c.islandClear.replace(/0\)$/, `${opacity})`);
  const solid = Math.max(0, Math.min(solidHeight, height - 36));
  const solidPct = Math.round((solid / height) * 100);
  const span = Math.max(1, 100 - solidPct);
  const p1 = Math.min(100, solidPct + Math.round(span * 0.34));
  const p2 = Math.min(100, solidPct + Math.round(span * 0.66));
  const blurTop = Math.round((height - solid) * 0.3);
  return (
    <View pointerEvents="none" style={{ position: "absolute", bottom: 0, left: 0, right: 0, height }}>
      <BlurView tint={dark ? "dark" : "light"} intensity={14} style={[StyleSheet.absoluteFill, { top: blurTop, bottom: Math.max(0, solid - 6) }]} />
      <View
        style={[
          StyleSheet.absoluteFill,
          {
            experimental_backgroundImage: `linear-gradient(to top, ${tint(1)} 0%, ${tint(1)} ${solidPct}%, ${tint(0.76)} ${p1}%, ${tint(0.32)} ${p2}%, ${tint(0)} 100%)`,
          },
        ]}
      />
    </View>
  );
}

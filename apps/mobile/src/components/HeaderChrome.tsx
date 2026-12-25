import { BlurView } from "expo-blur";
import { useState, type ReactNode } from "react";
import { Pressable, type PressableProps, type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import Animated, { cubicBezier } from "react-native-reanimated";
import Svg, { Line } from "react-native-svg";
import { GlassSurface, LIQUID } from "@/components/Glass";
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

/** 44pt circular header button with native iOS Liquid Glass shader (falling back to solid surface on older OS/web). */
export function HeaderButton({ label, background, onPress, children }: { label: string; background?: string; onPress: () => void; children: ReactNode }) {
  const c = useColors();
  const circle = {
    width: HEADER_BUTTON,
    height: HEADER_BUTTON,
    alignItems: "center" as const,
    justifyContent: "center" as const,
    borderRadius: HEADER_BUTTON / 2,
  };
  if (LIQUID && !background) {
    return (
      <PressableScale onPress={onPress} hitSlop={8} accessibilityLabel={label} style={circle}>
        <GlassSurface interactive style={circle}>
          {children}
        </GlassSurface>
      </PressableScale>
    );
  }
  return (
    <PressableScale onPress={onPress} hitSlop={8} accessibilityLabel={label} style={[circle, { backgroundColor: background ?? c.headerButtonBg }]}>
      {children}
    </PressableScale>
  );
}

/**
 * Soft top blur + fade veil: content softens and sinks into the island surface as it scrolls under the header.
 */
export function TopFade({ height }: { height: number }) {
  const c = useColors();
  const dark = useIsDark();
  const tint = (opacity: number) => c.islandClear.replace(/0\)$/, `${opacity})`);
  return (
    <View pointerEvents="none" style={{ position: "absolute", top: 0, left: 0, right: 0, height }}>
      <BlurView tint={dark ? "dark" : "light"} intensity={14} style={[StyleSheet.absoluteFill, { bottom: Math.round(height * 0.35) }]} />
      <View
        style={[
          StyleSheet.absoluteFill,
          {
            experimental_backgroundImage: `linear-gradient(to bottom, ${tint(0.96)} 0%, ${tint(0.9)} 32%, ${tint(0.72)} 54%, ${tint(0.38)} 74%, ${tint(0.11)} 90%, ${tint(0)} 100%)`,
          },
        ]}
      />
    </View>
  );
}

/**
 * Matching soft bottom blur + fade veil behind the floating composer and bottom tabs on non-chat tabs.
 */
export function BottomFade({ height }: { height: number }) {
  const c = useColors();
  const dark = useIsDark();
  const tint = (opacity: number) => c.islandClear.replace(/0\)$/, `${opacity})`);
  return (
    <View pointerEvents="none" style={{ position: "absolute", bottom: 0, left: 0, right: 0, height }}>
      <BlurView tint={dark ? "dark" : "light"} intensity={14} style={[StyleSheet.absoluteFill, { top: Math.round(height * 0.28) }]} />
      <View
        style={[
          StyleSheet.absoluteFill,
          {
            experimental_backgroundImage: `linear-gradient(to top, ${tint(0.96)} 0%, ${tint(0.88)} 38%, ${tint(0.66)} 62%, ${tint(0.28)} 82%, ${tint(0)} 100%)`,
          },
        ]}
      />
    </View>
  );
}

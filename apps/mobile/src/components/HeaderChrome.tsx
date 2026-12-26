import { BlurView } from "expo-blur";
import { useState, type ReactNode } from "react";
import { Pressable, type PressableProps, type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import Animated, { cubicBezier, type AnimatedStyle } from "react-native-reanimated";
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
      {blur && <BlurView tint={dark ? "dark" : "light"} intensity={10} style={[StyleSheet.absoluteFill, { bottom: Math.round(height * 0.28) }]} />}
      <View
        style={[
          StyleSheet.absoluteFill,
          {
            experimental_backgroundImage: `linear-gradient(to bottom, ${tint(0.56)} 0%, ${tint(0.38)} 40%, ${tint(0.16)} 70%, ${tint(0)} 100%)`,
          },
        ]}
      />
    </View>
  );
}

/** How far above the composer the bottom veil starts feathering in. */
const BOTTOM_FADE_ABOVE = 16;
/** Height of the feathered top ramp before the veil reaches 100% opaque island fill (34pt into the composer). */
const BOTTOM_FADE_RAMP = 50;

/**
 * Soft bottom fade veil anchored to the composer's top edge inside the dock container.
 * Uses a multi-stop gradient (never an unmasked BlurView) so single-line and tall composer states
 * never show a hard horizontal cut line, while reaching 100% opaque island fill behind the lower
 * composer and bottom tabs. On WebView tabs, PhoneScrollEdges adds the true progressive masked blur beneath it.
 */
export function BottomFade({ style }: { style?: StyleProp<AnimatedStyle<ViewStyle>> } = {}) {
  const c = useColors();
  const tint = (opacity: number) => c.islandClear.replace(/0\)$/, `${opacity})`);
  return (
    <Animated.View pointerEvents="none" style={[bottomFadeStyles.root, style]}>
      <View
        style={[
          bottomFadeStyles.ramp,
          {
            experimental_backgroundImage: `linear-gradient(to bottom, ${tint(0)} 0%, ${tint(0.06)} 20%, ${tint(0.24)} 40%, ${tint(0.58)} 64%, ${tint(0.86)} 84%, ${tint(1)} 100%)`,
          },
        ]}
      />
      <View style={[bottomFadeStyles.solid, { backgroundColor: c.island }]} />
    </Animated.View>
  );
}

const bottomFadeStyles = StyleSheet.create({
  root: { position: "absolute", top: -BOTTOM_FADE_ABOVE, left: 0, right: 0, bottom: -400 },
  ramp: { position: "absolute", top: 0, left: 0, right: 0, height: BOTTOM_FADE_RAMP },
  solid: { position: "absolute", top: BOTTOM_FADE_RAMP - 1, left: 0, right: 0, bottom: 0 },
});

import { BlurView } from "expo-blur";
import { GlassView, isLiquidGlassAvailable } from "expo-glass-effect";
import { SymbolView, type SFSymbol } from "expo-symbols";
import type { ReactNode } from "react";
import { Platform, Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import Animated from "react-native-reanimated";
import { Icon, type AppIcon } from "@/components/Icon";
import { NativeCircleButton } from "@/components/NativeControls";
import { useColors, useIsDark } from "@/lib/theme";

/** Liquid Glass on iOS 26; before it, the system's blur material with a hairline edge. Decided once: it cannot change while running. */
export const LIQUID = isLiquidGlassAvailable();

/** The 44pt circle every floating control is drawn in (Apple's minimum target). */
export const GLASS_CIRCLE = 44;

/**
 * A floating surface: a pill, a circle, the composer. Liquid Glass where iOS has it, else a blurred material in the system's chrome tint,
 * so content always shows through and nothing reads as a filled bar.
 */
export function GlassSurface({ children, style, interactive, tintColor }: { children?: ReactNode; style?: StyleProp<ViewStyle>; interactive?: boolean; tintColor?: string }) {
  const c = useColors();
  const dark = useIsDark();
  if (LIQUID)
    return (
      <GlassView isInteractive={interactive} tintColor={tintColor} style={style}>
        {children}
      </GlassView>
    );
  return (
    <View style={[style, s.clip, { borderColor: c.border }]}>
      <BlurView tint={dark ? "systemChromeMaterialDark" : "systemChromeMaterialLight"} intensity={90} style={s.material} />
      {tintColor && <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: tintColor, opacity: 0.85 }]} />}
      {children}
    </View>
  );
}

/** An SF Symbol, with the desktop's Central glyph where SF Symbols do not exist (web, Android). */
export function Glyph({ symbol, icon, size = 17, color, weight = "medium" }: { symbol: SFSymbol; icon: AppIcon; size?: number; color: string; weight?: "regular" | "medium" | "semibold" }) {
  if (Platform.OS !== "ios") return <Icon icon={icon} size={size} color={color} />;
  return <SymbolView name={symbol} size={size} tintColor={color} weight={weight} />;
}

/**
 * A round glass button: back, the menus, New tab. Its glyph is an SF Symbol. A press scales it to 0.96 in 120ms (the press is the
 * feedback a finger needs; Liquid Glass adds its own shimmer on top).
 */
export function GlassCircle({
  symbol,
  icon,
  label,
  onPress,
  size = GLASS_CIRCLE,
  children,
}: {
  symbol?: SFSymbol;
  icon?: AppIcon;
  label: string;
  onPress?: () => void;
  size?: number;
  children?: ReactNode;
}) {
  const c = useColors();
  // On iOS a plain round button is SwiftUI's own (NativeCircleButton): Liquid Glass on iOS 26, bordered before it.
  if (Platform.OS === "ios" && onPress && symbol && !children) return <NativeCircleButton symbol={symbol} label={label} onPress={onPress} />;
  const body = (pressed: boolean) => (
    <Animated.View style={[s.press, pressed && s.pressed]}>
      <GlassSurface interactive style={[s.center, { width: size, height: size, borderRadius: size / 2 }]}>
        {children ?? (symbol && icon && <Glyph symbol={symbol} icon={icon} color={c.text} />)}
      </GlassSurface>
    </Animated.View>
  );
  if (!onPress) return <View accessibilityLabel={label}>{body(false)}</View>;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} hitSlop={4}>
      {({ pressed }) => body(pressed)}
    </Pressable>
  );
}

const s = StyleSheet.create({
  center: { alignItems: "center", justifyContent: "center" },
  clip: { overflow: "hidden", borderWidth: StyleSheet.hairlineWidth },
  // Under the content wherever it is drawn: the web paints a positioned view over its static siblings, iOS by order.
  material: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, zIndex: -1 },
  press: { transitionProperty: "transform", transitionDuration: 120, transitionTimingFunction: "ease-out" },
  pressed: { transform: [{ scale: 0.96 }] },
});

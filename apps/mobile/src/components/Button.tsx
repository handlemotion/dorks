import { Button as SwiftButton, HStack, Host, Image, ProgressView, Text as SwiftText } from "@expo/ui/swift-ui";
import { buttonStyle, controlSize, disabled as disabledModifier, frame, tint } from "@expo/ui/swift-ui/modifiers";
import type { SFSymbol } from "expo-symbols";
import { useEffect, type ReactNode } from "react";
import { Platform, Pressable, StyleSheet, Text, View, type PressableProps, type StyleProp, type ViewStyle } from "react-native";
import { LIQUID } from "@/components/Glass";
import Animated, { Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withTiming } from "react-native-reanimated";
import { fonts, useColors, useIsDark } from "@/lib/theme";

const GLYPH = { sm: 15, field: 18 };

export interface ButtonProps extends Omit<PressableProps, "children"> {
  label: string;
  /** `primary` filled brand, `outline` bordered on the canvas, `quiet` text only (a secondary action in place), `apple` Sign in with Apple's black fill (white in dark). */
  intent?: "primary" | "outline" | "quiet" | "apple";
  size?: "sm" | "md" | "lg";
  /** A glyph before the label, drawn at `size` in `color`. On iOS a button with one (a brand's mark) stays this React Native button. */
  icon?: (glyph: { size: number; color: string }) => ReactNode;
  /** An SF Symbol before the label, for the native button on iOS. */
  systemImage?: SFSymbol;
  /** The action is running: dimmed like a disabled button, a spinner in place of the glyph. */
  isPending?: boolean;
}

/** Each intent's ink and fill. Apple's is black with white ink, inverted in dark mode (Sign in with Apple's own colours). */
function look(intent: NonNullable<ButtonProps["intent"]>, c: ReturnType<typeof useColors>, dark: boolean) {
  const apple = dark ? "#ffffff" : "#000000";
  switch (intent) {
    case "primary":
      return { ink: "#ffffff", fill: { backgroundColor: c.primaryButton, borderWidth: 1, borderColor: c.primary } };
    case "outline":
      return { ink: c.text, fill: { backgroundColor: c.surface, borderWidth: 1, borderColor: c.border } };
    case "apple":
      return { ink: dark ? "#000000" : "#ffffff", fill: { backgroundColor: apple, borderWidth: 1, borderColor: apple } };
    default:
      return { ink: c.text, fill: styles.quiet };
  }
}

/** A labelled action (Wok's iOS button): the label centred, a glyph or the pending spinner at the leading edge. Squeezes to 0.97 while pressed. */
export function Button({ label, intent = "primary", size = "md", isPending, disabled, icon, systemImage, style, ...props }: ButtonProps) {
  const c = useColors();
  // On iOS a filled or bordered button is SwiftUI's. A quiet one (a text link in place) stays this one: SwiftUI's borderless button
  // looks the same, and a Host sized to its content can run past its parent in @expo/ui 58.1 (expo/expo#54680).
  if (Platform.OS === "ios" && !icon && (intent === "primary" || intent === "outline"))
    return (
      <NativeButton
        label={label}
        intent={intent}
        size={size}
        isPending={isPending}
        disabled={!!disabled}
        systemImage={systemImage}
        onPress={() => props.onPress?.(undefined as never)}
        style={typeof style === "function" ? undefined : style}
      />
    );
  const dark = useIsDark();
  const { ink, fill } = look(intent, c, dark);
  const glyph = size === "sm" ? GLYPH.sm : GLYPH.field;
  const quiet = intent === "quiet";
  return (
    <Pressable
      {...props}
      accessibilityRole="button"
      accessibilityState={{ disabled: !!(disabled || isPending), busy: !!isPending }}
      disabled={disabled || isPending}
      style={(state) => [styles.base, styles[size], fill, (disabled || isPending) && styles.dimmed, state.pressed && styles.pressed, typeof style === "function" ? style(state) : style]}
    >
      {!quiet && (isPending || icon) ? <View style={[styles.lead, { width: glyph }]}>{isPending ? <Spinner size={glyph} color={ink} /> : icon?.({ size: glyph, color: ink })}</View> : null}
      <View style={[styles.row, quiet && styles.flush]}>
        {quiet && isPending ? <Spinner size={glyph} color={ink} /> : null}
        <Text maxFontSizeMultiplier={1.6} numberOfLines={1} style={[size === "sm" ? styles.smLabel : styles.label, { color: ink }]}>
          {label}
        </Text>
      </View>
    </Pressable>
  );
}

/**
 * SwiftUI's own button (iOS): Liquid Glass on iOS 26 (`glassProminent` for the primary action, `glass` for the others), bordered
 * before it. It spans its container, as the React Native one does (its width comes from layout; only its height from its content);
 * a pending one shows the system spinner before its label and takes no taps.
 */
function NativeButton({
  label,
  intent,
  size,
  isPending,
  disabled,
  systemImage,
  onPress,
  style,
}: {
  label: string;
  intent: "primary" | "outline";
  size: "sm" | "md" | "lg";
  isPending?: boolean;
  disabled: boolean;
  systemImage?: SFSymbol;
  onPress: () => void;
  style?: StyleProp<ViewStyle>;
}) {
  const c = useColors();
  const look = intent === "primary" ? (LIQUID ? "glassProminent" : "borderedProminent") : LIQUID ? "glass" : "bordered";
  return (
    <Host matchContents={{ vertical: true }} style={[styles.wide, style]}>
      <SwiftButton
        onPress={onPress}
        modifiers={[
          buttonStyle(look),
          controlSize(size === "lg" ? "large" : size === "sm" ? "small" : "regular"),
          tint(intent === "primary" ? c.primaryButton : c.text),
          disabledModifier(disabled || !!isPending),
        ]}
      >
        <HStack spacing={8} modifiers={[frame({ maxWidth: 10000 })]}>
          {isPending ? <ProgressView /> : systemImage ? <Image systemName={systemImage} /> : null}
          <SwiftText>{label}</SwiftText>
        </HStack>
      </SwiftButton>
    </Host>
  );
}

/** A ring that turns, for a pending button; still when Reduce Motion is on. */
export function Spinner({ size = 18, color }: { size?: number; color: string }) {
  const still = useReducedMotion();
  const angle = useSharedValue(0);
  useEffect(() => {
    angle.value = 0;
    if (!still) angle.value = withRepeat(withTiming(360, { duration: 750, easing: Easing.linear }), -1, false);
  }, [still, angle]);
  const spin = useAnimatedStyle(() => ({ transform: [{ rotate: `${angle.value}deg` }] }));
  const ring = size * 0.8;
  return (
    <Animated.View style={[{ width: size, height: size, alignItems: "center", justifyContent: "center" }, spin]}>
      <View style={{ width: ring, height: ring, borderRadius: ring / 2, borderWidth: 1.25, borderColor: color, borderTopColor: "transparent" }} />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wide: { alignSelf: "stretch" },
  base: { borderRadius: 999, alignItems: "center", justifyContent: "center" },
  sm: { minHeight: 34, paddingHorizontal: 14 },
  md: { minHeight: 44, paddingHorizontal: 18 },
  lg: { minHeight: 48, paddingHorizontal: 20 },
  quiet: { minHeight: 36, paddingHorizontal: 0, alignSelf: "flex-start" },
  /** A text-only button keeps its spinner inline, before the label. */
  flush: { paddingHorizontal: 0, gap: 6 },
  dimmed: { opacity: 0.5 },
  pressed: { transform: [{ scale: 0.97 }] },
  /** The glyph sits at the button's leading edge, so labels in a stack of buttons share one centre line. */
  lead: { position: "absolute", left: 20, top: 0, bottom: 0, alignItems: "center", justifyContent: "center" },
  row: { flexDirection: "row", alignItems: "center", maxWidth: "100%", paddingHorizontal: 28 },
  label: { flexShrink: 1, fontSize: 15, lineHeight: 20, fontFamily: fonts.medium },
  smLabel: { flexShrink: 1, fontSize: 13, lineHeight: 18, fontFamily: fonts.medium },
});

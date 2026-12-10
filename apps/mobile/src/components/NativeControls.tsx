import { Button, Host } from "@expo/ui/swift-ui";
import { accessibilityLabel, buttonBorderShape, buttonStyle, controlSize, labelStyle, tint } from "@expo/ui/swift-ui/modifiers";
import { isLiquidGlassAvailable } from "expo-glass-effect";
import type { SFSymbol } from "expo-symbols";
import { useColors } from "@/lib/theme";

const LIQUID = isLiquidGlassAvailable();

type ModifierConfig = ReturnType<typeof tint>;

/**
 * SwiftUI's round icon button, as the system's own toolbars draw it: the glass button style on iOS 26 (Liquid Glass, with its press
 * shimmer and haptic-free bounce), the bordered style before it. The glyph is ink, not the app tint. A Menu takes the same modifiers.
 */
export function circleModifiers(label: string, ink: string): ModifierConfig[] {
  return [labelStyle("iconOnly"), buttonStyle(LIQUID ? "glass" : "bordered"), buttonBorderShape("circle"), controlSize("large"), tint(ink), accessibilityLabel(label)];
}

/** A round native button: Back, New tab. */
export function NativeCircleButton({ symbol, label, onPress }: { symbol: SFSymbol; label: string; onPress: () => void }) {
  const c = useColors();
  return (
    <Host matchContents>
      <Button label={label} systemImage={symbol} onPress={onPress} modifiers={circleModifiers(label, c.text)} />
    </Host>
  );
}

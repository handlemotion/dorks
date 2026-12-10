import { Host, Menu, RNHostView } from "@expo/ui/swift-ui";
import { accessibilityLabel } from "@expo/ui/swift-ui/modifiers";
import type { SFSymbol } from "expo-symbols";
import type { ReactNode } from "react";
import { Platform } from "react-native";
import { GlassCircle } from "@/components/Glass";
import type { LucideIcon } from "@/components/Icon";
import { circleModifiers } from "@/components/NativeControls";
import { useColors } from "@/lib/theme";

/**
 * A round glass button that opens the system's menu (UIMenu through SwiftUI): the inbox's More and workspace switcher, a thread's More,
 * the composer's +. `children` are SwiftUI menu items (Button, Picker, Divider) from @expo/ui. With an SF Symbol the button itself is
 * SwiftUI's (the glass button style on iOS 26); `face` (your avatar) replaces the glyph with a React Native view on a glass circle.
 */
export function GlassMenu({ symbol, icon, label, face, children }: { symbol?: SFSymbol; icon?: LucideIcon; label: string; face?: ReactNode; children: ReactNode }) {
  const c = useColors();
  if (Platform.OS === "ios" && symbol && !face)
    return (
      <Host matchContents>
        <Menu label={label} systemImage={symbol} modifiers={circleModifiers(label, c.text)}>
          {children}
        </Menu>
      </Host>
    );
  return (
    <Host matchContents>
      <Menu
        modifiers={[accessibilityLabel(label)]}
        label={
          <RNHostView matchContents>
            <GlassCircle symbol={symbol} icon={icon} label={label}>
              {face}
            </GlassCircle>
          </RNHostView>
        }
      >
        {children}
      </Menu>
    </Host>
  );
}

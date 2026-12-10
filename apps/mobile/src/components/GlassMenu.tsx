import { Host, Menu, RNHostView } from "@expo/ui/swift-ui";
import { accessibilityLabel } from "@expo/ui/swift-ui/modifiers";
import type { SFSymbol } from "expo-symbols";
import type { ReactNode } from "react";
import { GlassCircle } from "@/components/Glass";
import type { LucideIcon } from "@/components/Icon";

/**
 * A round glass button that opens the system's menu (UIMenu through SwiftUI): the inbox's More and workspace switcher, a thread's More,
 * the composer's +. `children` are SwiftUI menu items (Button, Picker, Divider) from @expo/ui; `face` replaces the glyph.
 */
export function GlassMenu({ symbol, icon, label, face, children }: { symbol?: SFSymbol; icon?: LucideIcon; label: string; face?: ReactNode; children: ReactNode }) {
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

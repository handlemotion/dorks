import type { LucideIcon } from "lucide-react-native";
import GitMerge from "lucide-react-native/icons/git-merge";
import GitPullRequest from "lucide-react-native/icons/git-pull-request";
import GitPullRequestClosed from "lucide-react-native/icons/git-pull-request-closed";
import GitPullRequestDraft from "lucide-react-native/icons/git-pull-request-draft";
import { RNHostView } from "@expo/ui/swift-ui";
import { Platform, View, type StyleProp, type ViewStyle } from "react-native";
import Svg, { Path } from "react-native-svg";
import { prColor, useColors } from "@/lib/theme";

export type { LucideIcon };

/**
 * Every glyph is the desktop's: Lucide, the set apps/web draws, at the same version. One stroke at every size, 1.33pt (Lucide's 2 on
 * the desktop's 16px icons), so a 12pt chevron and a 44pt cloud read as one weight. The floating chrome's glyphs are SF Symbols
 * instead (`Glyph` in Glass.tsx), as the system's own buttons beside them are.
 */
export const ICON_STROKE = 4 / 3;

export function Icon({
  icon: Glyph,
  size = 16,
  color,
  fill,
  label,
  style,
}: {
  icon: LucideIcon;
  size?: number;
  color: string;
  /** Fills the shape too, as the desktop's Stop square. */
  fill?: boolean;
  /** Read aloud; without one the icon is decoration. */
  label?: string;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <Glyph
      size={size}
      color={color}
      fill={fill ? color : "none"}
      strokeWidth={(ICON_STROKE * 24) / size}
      style={style}
      {...(label ? labelled(label) : hidden)}
    />
  );
}

// The SVG is a DOM <svg> on web, where React Native's own accessibility props are unknown attributes: there it takes ARIA instead.
const web = Platform.OS === "web";
const labelled = (label: string) =>
  (web ? { role: "img", "aria-label": label } : { accessible: true, accessibilityRole: "image", accessibilityLabel: label }) as object;
const hidden = (web ? { "aria-hidden": true } : { accessible: false, importantForAccessibility: "no-hide-descendants" }) as object;

/** An icon inside a native (SwiftUI) label, such as a menu's trigger, centred in a `box`-point square. */
export function HostedIcon({ box, ...icon }: { icon: LucideIcon; size?: number; color: string; box?: number }) {
  const side = box ?? icon.size ?? 16;
  return (
    <RNHostView matchContents>
      <View style={{ width: side, height: side, alignItems: "center", justifyContent: "center" }}>
        <Icon {...icon} />
      </View>
    </RNHostView>
  );
}

/** A pull request's state, as the desktop's PrIcon (apps/web/src/components/PrStatus.tsx): open, draft, merged or closed, in its colour. */
export function PrIcon({ state, draft, size = 14 }: { state: "open" | "merged" | "closed" | undefined; draft?: boolean; size?: number }) {
  const c = useColors();
  const glyph = state === "merged" ? GitMerge : state === "closed" ? GitPullRequestClosed : state === "open" && draft ? GitPullRequestDraft : GitPullRequest;
  const label = state === "merged" ? "Merged" : state === "closed" ? "Closed" : draft ? "Draft" : "Open";
  return <Icon icon={glyph} size={size} color={prColor(c, state, draft)} label={state ? label : undefined} />;
}

/** The desktop composer's send arrow (ChatComposer's SendArrow): Lucide's ArrowUp sits high, so its shaft spans the box. */
export function SendArrow({ size = 16, color }: { size?: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke={color} strokeWidth={(ICON_STROKE * 16) / size} strokeLinecap="round" strokeLinejoin="round">
      <Path d="M8 13.25V2.75M3.5 7.25 8 2.75l4.5 4.5" />
    </Svg>
  );
}

/** Apple's logo for Continue with Apple, the sign-in site's AppleIcon (apps/site/src/components/icons.tsx). Lucide has no brand marks. */
/** GitHub's mark (Octicons). */
export function GithubLogo({ size = 16, color }: { size?: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 16 16" fill={color}>
      <Path d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z" />
    </Svg>
  );
}

export function AppleLogo({ size = 16, color }: { size?: number; color: string }) {
  return (
    <Svg width={(size * 14) / 17} height={size} viewBox="0 0 14 17" fill={color}>
      <Path d="M11.66 8.95c-.02-1.88 1.54-2.79 1.61-2.83-.88-1.29-2.25-1.46-2.73-1.48-1.15-.12-2.27.69-2.86.69-.6 0-1.5-.67-2.47-.65-1.26.02-2.43.74-3.08 1.87-1.33 2.3-.34 5.7.94 7.56.63.91 1.38 1.93 2.36 1.89.95-.04 1.31-.61 2.46-.61 1.14 0 1.47.61 2.46.59 1.02-.02 1.66-.92 2.28-1.84.73-1.05 1.02-2.08 1.04-2.13-.02-.01-1.99-.76-2.01-3.06ZM9.79 3.43c.52-.64.88-1.52.78-2.41-.76.03-1.69.51-2.23 1.14-.48.55-.91 1.46-.8 2.32.85.07 1.72-.43 2.25-1.05Z" />
    </Svg>
  );
}

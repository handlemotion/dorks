import { AppleMark, ArrowUp, GithubMark, GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft, type AppIcon } from "@/components/icons";
import { RNHostView } from "@expo/ui/swift-ui";
import { Platform, View, type StyleProp, type ViewStyle } from "react-native";
import { prColor, useColors } from "@/lib/theme";

export type { AppIcon };

/** Every glyph is the desktop's, from Central Icons (icons.ts), whose strokes scale with the size. The floating chrome's are SF Symbols (`Glyph` in Glass.tsx). */

export function Icon({
  icon: Glyph,
  size = 16,
  color,
  label,
  style,
}: {
  icon: AppIcon;
  size?: number;
  color: string;
  /** Read aloud; without one the icon is decoration. */
  label?: string;
  style?: StyleProp<ViewStyle>;
}) {
  return <Glyph size={size} color={color} style={style} {...(label ? labelled(label) : hidden)} />;
}

// The SVG is a DOM <svg> on web, where React Native's own accessibility props are unknown attributes: there it takes ARIA instead.
const web = Platform.OS === "web";
const labelled = (label: string) => (web ? { role: "img", "aria-label": label } : { accessible: true, accessibilityRole: "image", accessibilityLabel: label }) as object;
const hidden = (web ? { "aria-hidden": true } : { accessible: false, importantForAccessibility: "no-hide-descendants" }) as object;

/** An icon inside a native (SwiftUI) label, such as a menu's trigger, centred in a `box`-point square. */
export function HostedIcon({ box, ...icon }: { icon: AppIcon; size?: number; color: string; box?: number }) {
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

/** The desktop composer's send arrow. */
export const SendArrow = ({ size = 16, color }: { size?: number; color: string }) => <Icon icon={ArrowUp} size={size} color={color} />;

/** GitHub's mark. */
export const GithubLogo = ({ size = 16, color }: { size?: number; color: string }) => <Icon icon={GithubMark} size={size} color={color} />;

/** Apple's logo for Continue with Apple. */
export const AppleLogo = ({ size = 16, color }: { size?: number; color: string }) => <Icon icon={AppleMark} size={size} color={color} />;

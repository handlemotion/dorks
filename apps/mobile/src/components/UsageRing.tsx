import { StyleSheet, View } from "react-native";
import Svg, { Circle } from "react-native-svg";
import { Icon } from "@/components/Icon";
import { AppleMark, Server, Smartphone } from "@/components/icons";
import { ProviderIcon } from "@/components/ProviderIcon";
import { useColors, useIsDark } from "@/lib/theme";
import type { WidgetUsageRing } from "@/widgets/types";

function ringStrokeColor(tone: WidgetUsageRing["tone"], dark: boolean): string {
  if (tone === "deficit") return dark ? "#f85149" : "#cf222e";
  if (tone === "warning") return dark ? "#f59e0b" : "#d97706";
  return dark ? "#34d399" : "#17a857";
}

function RingCenterIcon({ provider, size, color }: { provider: WidgetUsageRing["provider"]; size: number; color: string }) {
  if (provider === "claude") return <ProviderIcon provider="claude" size={size} />;
  if (provider === "gemini" || provider === "antigravity") return <ProviderIcon provider="gemini" size={size} />;
  if (provider === "mac") return <Icon icon={AppleMark} size={size} color={color} />;
  if (provider === "simulator") return <Icon icon={Smartphone} size={size} color={color} />;
  return <Icon icon={Server} size={size} color={color} />;
}

/**
 * Battery-style circular usage gauge matching the iOS Home Screen Usage widget:
 * remaining progress arc, optional pace marker dot on the circumference, and provider glyph inside.
 */
export function UsageRing({ ring, size = 54, strokeWidth = 5 }: { ring: WidgetUsageRing; size?: number; strokeWidth?: number }) {
  const c = useColors();
  const dark = useIsDark();
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, ring.remainingPercent));
  const visibleFraction = clamped > 0 ? Math.max(clamped / 100, 0.03) : 0;
  const dashOffset = circumference * (1 - visibleFraction);
  const trackColor = dark ? "rgba(255,255,255,0.12)" : "rgba(0,0,0,0.08)";
  const arcColor = ringStrokeColor(ring.tone, dark);

  const expected = ring.expectedRemainingPercent;
  const hasPace = expected !== undefined && expected >= 5 && expected <= 95;
  const angle = hasPace ? ((-90 + expected * 3.6) * Math.PI) / 180 : 0;
  const dotCx = size / 2 + Math.cos(angle) * radius;
  const dotCy = size / 2 + Math.sin(angle) * radius;

  return (
    <View style={[s.wrap, { width: size, height: size }]}>
      <Svg width={size} height={size} style={StyleSheet.absoluteFill}>
        <Circle cx={size / 2} cy={size / 2} r={radius} stroke={trackColor} strokeWidth={strokeWidth} fill="none" />
        {visibleFraction > 0 && (
          <Circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            stroke={arcColor}
            strokeWidth={strokeWidth}
            strokeDasharray={`${circumference} ${circumference}`}
            strokeDashoffset={dashOffset}
            strokeLinecap="round"
            fill="none"
            rotation={-90}
            origin={`${size / 2}, ${size / 2}`}
          />
        )}
        {hasPace && <Circle cx={dotCx} cy={dotCy} r={strokeWidth * 0.44} fill={c.text} fillOpacity={0.75} stroke={c.card} strokeWidth={1.3} />}
      </Svg>
      <RingCenterIcon provider={ring.provider} size={Math.round(size * 0.34)} color={c.text} />
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { alignItems: "center", justifyContent: "center" },
});

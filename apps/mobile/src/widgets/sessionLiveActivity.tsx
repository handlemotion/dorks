import { Circle, HStack, Image, Spacer, Text, VStack } from "@expo/ui/swift-ui";
import { activityBackgroundTint, font, foregroundStyle, frame, lineLimit, monospacedDigit, multilineTextAlignment, opacity, padding, truncationMode } from "@expo/ui/swift-ui/modifiers";
import { createLiveActivity, type LiveActivityEnvironment } from "expo-widgets";
import type { ActivitySessionState } from "./types";

function SessionLiveActivityLayout(props: ActivitySessionState, environment: LiveActivityEnvironment) {
  "widget";

  const dark = environment.colorScheme === "dark";
  const stale = Boolean(environment.isStale);

  const colors = dark
    ? { ink: "#fafafa", muted: "#9ca3af", green: "#3fb950", amber: "#fbbf24", purple: "#a371f7", red: "#f85149", bannerBg: "#141416" }
    : { ink: "#0a0a0a", muted: "#737373", green: "#1a7f37", amber: "#d97706", purple: "#8250df", red: "#cf222e", bannerBg: "#ffffff" };

  const prColors: Record<string, string> = { merged: colors.purple, closed: colors.red, open: colors.green };
  const prTint = prColors[props.prState ?? ""] ?? colors.green;
  const hasTimer = props.status === "working" && !stale && typeof props.startedAt === "number" && props.startedAt > 0;
  const extraCount = props.runningCount > 1 ? props.runningCount - 1 : 0;
  const subtitle = stale ? "Open Dorks to refresh" : props.subtitle;

  const statusMeta: Record<string, { label: string; short: string; color: string; symbol: "progress.indicator" | "exclamationmark.circle.fill" | "checkmark.circle.fill" }> = {
    attention: { label: "Needs you", short: "Action", color: colors.amber, symbol: "exclamationmark.circle.fill" },
    error: { label: "Failed", short: "Error", color: colors.red, symbol: "exclamationmark.circle.fill" },
    done: { label: "Done", short: "Done", color: colors.green, symbol: "checkmark.circle.fill" },
    working: { label: "", short: "Live", color: stale ? colors.muted : colors.ink, symbol: "progress.indicator" },
  };
  const meta = statusMeta[props.status] ?? statusMeta.working;

  const statusSymbol = (size: number) =>
    props.status === "attention" ? (
      <Circle modifiers={[foregroundStyle(colors.amber), frame({ width: size * 0.65, height: size * 0.65 })]} />
    ) : (
      <Image systemName={meta.symbol} size={size} color={meta.color} />
    );

  const trailingLabel = () => {
    if (hasTimer) {
      return (
        <Text
          date={new Date(props.startedAt!)}
          dateStyle="timer"
          modifiers={[font({ size: 12.5, weight: "regular" }), monospacedDigit(), foregroundStyle(colors.muted), multilineTextAlignment("trailing"), lineLimit(1)]}
        />
      );
    }
    if (props.prNumber !== undefined) {
      return <Text modifiers={[font({ size: 12.5, weight: "medium" }), monospacedDigit(), foregroundStyle(prTint), lineLimit(1)]}>{`#${props.prNumber}`}</Text>;
    }
    return meta.label ? <Text modifiers={[font({ size: 12, weight: "medium" }), foregroundStyle(meta.color), lineLimit(1)]}>{meta.label}</Text> : null;
  };

  return {
    banner: (
      <HStack spacing={12} alignment="center" modifiers={[padding({ horizontal: 16, vertical: 14 }), activityBackgroundTint(colors.bannerBg), ...(stale ? [opacity(0.75)] : [])]}>
        <HStack alignment="center" modifiers={[frame({ width: 20, height: 20, alignment: "center" })]}>
          {statusSymbol(16)}
        </HStack>
        <VStack alignment="leading" spacing={2}>
          <Text modifiers={[font({ size: 14.5, weight: "medium" }), foregroundStyle(colors.ink), lineLimit(1), truncationMode("tail")]}>{props.title}</Text>
          <Text modifiers={[font({ size: 12.5, weight: "regular" }), foregroundStyle(colors.muted), lineLimit(1), truncationMode("tail")]}>{subtitle}</Text>
        </VStack>
        <Spacer minLength={8} />
        <VStack alignment="trailing" spacing={2}>
          {trailingLabel()}
          {extraCount > 0 ? <Text modifiers={[font({ size: 11, weight: "regular" }), monospacedDigit(), foregroundStyle(colors.muted), lineLimit(1)]}>{`+${extraCount}`}</Text> : null}
        </VStack>
      </HStack>
    ),
    compactLeading: (
      <HStack alignment="center" modifiers={[padding({ leading: 2 })]}>
        {statusSymbol(13)}
      </HStack>
    ),
    compactTrailing: (
      <HStack alignment="center" modifiers={[padding({ trailing: 2 }), frame({ maxWidth: 48, alignment: "trailing" })]}>
        {hasTimer ? (
          <Text
            date={new Date(props.startedAt!)}
            dateStyle="timer"
            modifiers={[font({ size: 12, weight: "regular" }), monospacedDigit(), foregroundStyle("#e5e7eb"), multilineTextAlignment("trailing"), lineLimit(1)]}
          />
        ) : (
          <Text modifiers={[font({ size: 12, weight: "medium" }), foregroundStyle(meta.color), lineLimit(1)]}>{meta.short}</Text>
        )}
      </HStack>
    ),
    minimal: statusSymbol(13),
    expandedLeading: (
      <HStack spacing={6} alignment="center" modifiers={[padding({ leading: 4 })]}>
        {statusSymbol(14)}
        <Text modifiers={[font({ size: 13, weight: "medium" }), foregroundStyle("#a1a1aa"), lineLimit(1)]}>Dorks</Text>
      </HStack>
    ),
    expandedTrailing: (
      <HStack alignment="center" modifiers={[padding({ trailing: 4 })]}>
        {trailingLabel()}
      </HStack>
    ),
    expandedBottom: (
      <VStack alignment="leading" spacing={2} modifiers={[padding({ horizontal: 4, bottom: 4 }), frame({ maxWidth: Infinity, alignment: "leading" })]}>
        <Text modifiers={[font({ size: 15, weight: "medium" }), foregroundStyle("#fafafa"), lineLimit(1), truncationMode("tail")]}>{props.title}</Text>
        <HStack spacing={6} alignment="center">
          <Text modifiers={[font({ size: 13, weight: "regular" }), foregroundStyle("#a1a1aa"), lineLimit(1), truncationMode("tail")]}>{subtitle}</Text>
          {extraCount > 0 ? (
            <>
              <Spacer minLength={6} />
              <Text modifiers={[font({ size: 12, weight: "regular" }), monospacedDigit(), foregroundStyle("#a1a1aa"), lineLimit(1)]}>{`+${extraCount} more`}</Text>
            </>
          ) : null}
        </HStack>
      </VStack>
    ),
  };
}

export const SessionLiveActivity = createLiveActivity<ActivitySessionState>("SessionLiveActivity", SessionLiveActivityLayout);
export default SessionLiveActivity;

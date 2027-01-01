import { Circle, HStack, Image, Link, Spacer, Text, VStack } from "@expo/ui/swift-ui";
import { containerBackground, font, foregroundStyle, frame, lineLimit, monospacedDigit, padding, truncationMode, widgetURL } from "@expo/ui/swift-ui/modifiers";
import { createWidget, type WidgetEnvironment } from "expo-widgets";
import type { SessionsWidgetProps, WidgetSessionItem } from "./types";

const INITIAL_PROPS: SessionsWidgetProps = {
  header: "Dorks",
  sessions: [
    { id: "sample-1", title: "Fix auth token refresh race", status: "unread", prNumber: 412, prState: "open" },
    { id: "sample-2", title: "Add retry logic to upload flow", status: "working" },
    { id: "sample-3", title: "Migrate to new payments SDK", status: "pr_open", prNumber: 409, prState: "open" },
    { id: "sample-4", title: "Untangle settings navigation", status: "pr_merged", prNumber: 401, prState: "merged" },
  ],
};

function SessionsWidgetLayout(props: SessionsWidgetProps, environment: WidgetEnvironment) {
  "widget";

  const dark = environment.colorScheme === "dark";
  const family = environment.widgetFamily ?? "systemMedium";
  const isSmall = family === "systemSmall";

  const colors = dark
    ? { bg: "#161618", header: "#f5f5f5", row: "#d4d4d8", muted: "#8e8e93", dot: "#3f3f46", blue: "#4f80ff", amber: "#fbbf24", green: "#3fb950", purple: "#a371f7", red: "#f85149" }
    : { bg: "#ffffff", header: "#0a0a0a", row: "#262626", muted: "#737373", dot: "#d4d4d8", blue: "#3b6be8", amber: "#d97706", green: "#1a7f37", purple: "#8250df", red: "#cf222e" };

  const familyLimits: Record<string, { rows: number; gap: number }> = {
    systemSmall: { rows: 3, gap: 8 },
    systemLarge: { rows: 8, gap: 10 },
  };
  const layout = familyLimits[family] ?? { rows: 4, gap: 9 };
  const rows: WidgetSessionItem[] = Array.isArray(props?.sessions) ? props.sessions.slice(0, layout.rows) : [];
  const header = props?.header || "Dorks";
  const prColors: Record<string, string> = { open: colors.green, merged: colors.purple, closed: colors.red };

  const renderStatusMark = (item: WidgetSessionItem) => {
    const dots: Record<string, { color: string; size: number }> = {
      unread: { color: colors.blue, size: 7.5 },
      attention: { color: colors.amber, size: 7.5 },
      idle: { color: colors.dot, size: 6 },
    };
    const dot = dots[item.status];
    if (dot) return <Circle modifiers={[foregroundStyle(dot.color), frame({ width: dot.size, height: dot.size })]} />;

    const icons: Record<string, { name: "progress.indicator" | "exclamationmark.circle" | "arrow.triangle.pull" | "arrow.triangle.merge" | "xmark.circle"; color: string }> = {
      working: { name: "progress.indicator", color: colors.muted },
      error: { name: "exclamationmark.circle", color: colors.red },
      pr_open: { name: "arrow.triangle.pull", color: colors.green },
      pr_merged: { name: "arrow.triangle.merge", color: colors.purple },
      pr_closed: { name: "xmark.circle", color: colors.red },
    };
    const icon = icons[item.status];
    return icon ? <Image systemName={icon.name} size={13} color={icon.color} /> : null;
  };

  const renderRowBody = (item: WidgetSessionItem) => {
    const prText = item.prCount && item.prCount > 1 ? `${item.prCount} PRs` : item.prNumber !== undefined ? `#${item.prNumber}` : null;
    return (
      <HStack spacing={8} alignment="center">
        <Text modifiers={[font({ size: isSmall ? 12.5 : 13.5, weight: "regular" }), foregroundStyle(colors.row), lineLimit(1), truncationMode("tail")]}>{item.title}</Text>
        <Spacer minLength={6} />
        {!isSmall && item.conflict ? <Image systemName="exclamationmark.triangle" size={11} color={colors.red} /> : null}
        {!isSmall && prText ? (
          <Text modifiers={[font({ size: 11.5, weight: "regular" }), monospacedDigit(), foregroundStyle(prColors[item.prState ?? ""] ?? colors.muted), lineLimit(1)]}>{prText}</Text>
        ) : null}
        <HStack alignment="center" modifiers={[frame({ width: 16, height: 16, alignment: "center" })]}>
          {renderStatusMark(item)}
        </HStack>
      </HStack>
    );
  };

  return (
    <VStack
      alignment="leading"
      spacing={isSmall ? 8 : 10}
      modifiers={[
        padding({ all: 2 }),
        frame({ maxWidth: Infinity, maxHeight: Infinity, alignment: "topLeading" }),
        containerBackground(colors.bg, "widget"),
        ...(isSmall ? [widgetURL("dorks://")] : []),
      ]}
    >
      <HStack alignment="center">
        <Text modifiers={[font({ size: isSmall ? 14 : 15, weight: "medium" }), foregroundStyle(colors.header), lineLimit(1)]}>{header}</Text>
        <Spacer />
      </HStack>

      {rows.length === 0 ? (
        <VStack alignment="leading" modifiers={[frame({ maxWidth: Infinity, maxHeight: Infinity, alignment: "leading" })]}>
          <Text modifiers={[font({ size: 13, weight: "regular" }), foregroundStyle(colors.muted), lineLimit(2)]}>{props?.signedOut ? "Sign in to see your sessions" : "No active sessions"}</Text>
        </VStack>
      ) : (
        <VStack alignment="leading" spacing={layout.gap}>
          {rows.map((item) =>
            isSmall ? (
              <HStack key={item.id}>{renderRowBody(item)}</HStack>
            ) : (
              <Link key={item.id} destination={`dorks://chat/${encodeURIComponent(item.id)}`}>
                {renderRowBody(item)}
              </Link>
            ),
          )}
        </VStack>
      )}
      <Spacer minLength={0} />
    </VStack>
  );
}

export const SessionsWidget = createWidget<SessionsWidgetProps>("SessionsWidget", SessionsWidgetLayout, INITIAL_PROPS);
export default SessionsWidget;

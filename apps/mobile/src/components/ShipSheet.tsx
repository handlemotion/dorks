import type { ShipStage, ShipView } from "@dorks/shared";
import * as Haptics from "expo-haptics";
import { Image } from "expo-image";
import { useEffect, useState } from "react";
import { ActivityIndicator, Linking, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { PressableScale } from "@/components/HeaderChrome";
import { Icon } from "@/components/Icon";
import { ChevronRight, Circle, CircleCheck, TriangleAlert, X } from "@/components/icons";
import { SheetHeader } from "@/components/SheetChrome";
import { useNativeSheet } from "@/lib/sheetStore";
import { useColors } from "@/lib/theme";

export type ShipSheetContentProps = {
  ship: ShipView;
  baseUrl: string;
  token: string;
  onClose: () => void;
};

/**
 * Native iOS `formSheet` drawer for post-merge shipping checks (workflows, deployments, and live verify checks).
 * Presented natively over the root stack so it always floats cleanly above the composer and bottom tabs.
 */
export function ShipSheet({ visible, ship, baseUrl, token, onClose }: { visible: boolean; ship?: ShipView; baseUrl: string; token: string; onClose: () => void }) {
  useNativeSheet("ship", "/sheet/ship", visible && !!ship, {
    ship: ship as ShipView,
    baseUrl,
    token,
    onClose,
  });
  return null;
}

function headline(ship: ShipView): string {
  const pr = `#${ship.number}`;
  switch (ship.status) {
    case "watching":
      return `Shipping ${pr}`;
    case "shipped":
      return `Shipped ${pr}`;
    case "failed":
      return `${pr} failed to ship`;
    case "stalled":
      return `${pr} still shipping`;
    case "quiet":
      return `Merged ${pr}`;
  }
}

function formatDuration(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return rem ? `${min}m ${rem}s` : `${min}m`;
}

function lastEnd(stages: ShipStage[], fallback: number): number {
  const ends = stages.flatMap((st) => (st.endedAt !== undefined ? [st.endedAt] : []));
  return ends.length ? Math.max(...ends) : fallback;
}

function hostOf(url: string): string {
  return url.replace(/^https?:\/\//, "").replace(/\/$/, "");
}

function openExternal(url: string) {
  if (/^https?:\/\//i.test(url)) {
    void Haptics.selectionAsync();
    void Linking.openURL(url).catch(() => {});
  }
}

function useTick(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [active]);
  return now;
}

/**
 * Renders directly as a root ScrollView so react-native-screens sizes it to the exact `formSheet` detent.
 */
export function ShipSheetContent({ ship, baseUrl, token, onClose }: ShipSheetContentProps) {
  const c = useColors();
  const { bottom } = useSafeAreaInsets();
  const watching = ship.endedAt === undefined;
  const now = useTick(watching);
  const { stages } = ship;
  const elapsed = watching ? formatDuration(now - ship.startedAt) : stages.length ? formatDuration(lastEnd(stages, ship.endedAt ?? ship.startedAt) - ship.startedAt) : undefined;
  const live = [...stages].reverse().find((st) => st.kind === "deployment" && st.state === "passed" && st.environmentUrl)?.environmentUrl;
  const bad = ship.status === "failed" || ship.status === "stalled";
  const passed = stages.filter((st) => st.state === "passed").length;
  const commitUrl = ship.repo && ship.sha ? `https://github.com/${ship.repo}/commit/${ship.sha}` : undefined;

  return (
    <ScrollView style={[s.scroll, { backgroundColor: c.shell }]} contentContainerStyle={[s.content, { paddingBottom: Math.max(bottom, 16) + 12 }]} showsVerticalScrollIndicator={false}>
      <SheetHeader title={headline(ship)} titleColor={bad ? c.danger : c.text} closeLabel="Close shipping checks" onClose={onClose} />

      <View style={s.body}>
        <View style={s.metaStrip}>
          {commitUrl && (
            <PressableScale onPress={() => openExternal(commitUrl)} accessibilityLabel={`Commit ${ship.sha.slice(0, 7)}`} style={[s.pill, { backgroundColor: c.card, borderColor: c.hairline }]}>
              <Text style={[s.monoPill, { color: c.text }]}>{ship.sha.slice(0, 7)}</Text>
            </PressableScale>
          )}
          {stages.length > 0 && (
            <View style={[s.pill, { backgroundColor: c.card, borderColor: c.hairline }]}>
              <Text style={[s.pillText, { color: c.muted }]}>
                {passed}/{stages.length} passed
              </Text>
            </View>
          )}
          {elapsed && (
            <View style={[s.pill, { backgroundColor: c.card, borderColor: c.hairline }]}>
              <Text style={[s.pillText, { color: c.muted }]}>{elapsed}</Text>
            </View>
          )}
          {live && (
            <PressableScale onPress={() => openExternal(live)} accessibilityLabel={`Open ${hostOf(live)}`} style={[s.pill, s.livePill, { backgroundColor: c.card, borderColor: c.hairline }]}>
              <Text numberOfLines={1} style={[s.pillText, { color: c.brand }]}>
                {hostOf(live)}
              </Text>
              <Icon icon={ChevronRight} size={13} color={c.brand} />
            </PressableScale>
          )}
        </View>

        <View style={[s.card, { backgroundColor: c.card }]}>
          {stages.length > 0 ? (
            stages.map((stage, i) => (
              <View key={stage.id}>
                {i > 0 && <View style={[s.divider, { backgroundColor: c.hairline }]} />}
                <StageRow stage={stage} now={now} baseUrl={baseUrl} token={token} />
              </View>
            ))
          ) : (
            <View style={s.row}>
              <ActivityIndicator size="small" color={c.muted} style={s.iconBox} />
              <Text style={[s.stageName, { color: c.muted }]}>{watching ? "Waiting for workflows and deploys to start" : "No checks reported"}</Text>
            </View>
          )}
        </View>
      </View>
    </ScrollView>
  );
}

function StageStatusIcon({ state }: { state: ShipStage["state"] }) {
  const c = useColors();
  switch (state) {
    case "running":
      return <ActivityIndicator size="small" color={c.muted} />;
    case "passed":
      return <Icon icon={CircleCheck} size={18} color={c.open} />;
    case "failed":
      return <Icon icon={TriangleAlert} size={17} color={c.danger} />;
    case "skipped":
      return <Icon icon={X} size={15} color={c.subtle} />;
    default:
      return <Icon icon={Circle} size={16} color={c.subtle} />;
  }
}

function StageRow({ stage, now, baseUrl, token }: { stage: ShipStage; now: number; baseUrl: string; token: string }) {
  const c = useColors();
  const elapsed = stage.startedAt !== undefined && (stage.endedAt !== undefined || stage.state === "running") ? formatDuration((stage.endedAt ?? now) - stage.startedAt) : undefined;
  const muted = stage.state === "pending" || stage.state === "skipped";
  const imageUri = stage.kind === "verify" && stage.image ? `${baseUrl}/api/images/${encodeURIComponent(stage.image)}` : undefined;

  const inner = (
    <View style={s.rowWrap}>
      <View style={s.row}>
        <View style={s.iconBox}>
          <StageStatusIcon state={stage.state} />
        </View>
        <View style={s.stageText}>
          <Text style={[s.stageName, { color: stage.state === "failed" ? c.danger : muted ? c.muted : c.text }]}>{stage.name}</Text>
          {stage.detail ? <Text style={[s.stageDetail, { color: c.muted }]}>{stage.detail}</Text> : null}
        </View>
        {elapsed && <Text style={[s.elapsed, { color: c.muted }]}>{elapsed}</Text>}
        {stage.url && <Icon icon={ChevronRight} size={15} color={c.subtle} />}
      </View>
      {imageUri && (
        <View style={s.shotWrap}>
          <Image
            source={{ uri: imageUri, headers: { authorization: `Bearer ${token}` } }}
            contentFit="cover"
            style={[s.shot, { backgroundColor: c.fill, borderColor: c.hairline }]}
            accessibilityLabel="Live verification screenshot"
          />
        </View>
      )}
    </View>
  );

  if (stage.url) {
    return (
      <Pressable accessibilityRole="link" accessibilityLabel={stage.name} onPress={() => openExternal(stage.url!)} style={({ pressed }) => pressed && { backgroundColor: c.fill }}>
        {inner}
      </Pressable>
    );
  }
  return inner;
}

const s = StyleSheet.create({
  scroll: { flex: 1 },
  content: { flexGrow: 1 },
  body: { paddingHorizontal: 16, gap: 14 },
  metaStrip: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    height: 30,
    paddingHorizontal: 11,
    borderRadius: 15,
    borderWidth: StyleSheet.hairlineWidth,
  },
  livePill: { maxWidth: "100%" },
  monoPill: { fontSize: 12.5, fontFamily: "Menlo", fontWeight: "500" },
  pillText: { fontSize: 12.5, fontWeight: "500", fontVariant: ["tabular-nums"], flexShrink: 1 },
  card: { borderRadius: 20, borderCurve: "continuous", overflow: "hidden" },
  divider: { height: StyleSheet.hairlineWidth, marginLeft: 46 },
  rowWrap: { paddingHorizontal: 16, paddingVertical: 13, gap: 10 },
  row: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  iconBox: { width: 20, height: 22, alignItems: "center", justifyContent: "center" },
  stageText: { flex: 1, minWidth: 0, gap: 3 },
  stageName: { fontSize: 15, lineHeight: 21, fontWeight: "500" },
  stageDetail: { fontSize: 13.5, lineHeight: 19 },
  elapsed: { fontSize: 12.5, lineHeight: 21, fontVariant: ["tabular-nums"] },
  shotWrap: { paddingLeft: 32 },
  shot: { width: "100%", aspectRatio: 16 / 10, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth },
});

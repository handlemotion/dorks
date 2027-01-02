import type { Usage } from "@dorks/client";
import { useDorksClient, useUsage } from "@dorks/client/react";
import {
  computeSessionForecast,
  computeUsagePace,
  formatCountdown,
  formatPaceDetail,
  formatUpdatedAgo,
  MONTHLY_WINDOW_MINUTES,
  SESSION_WINDOW_MINUTES,
  WEEKLY_WINDOW_MINUTES,
  type ProviderUsageSnapshot,
  type UsageWindow,
} from "@dorks/shared";
import * as Haptics from "expo-haptics";
import { useEffect, useState } from "react";
import { ActivityIndicator, Linking, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { Glyph } from "@/components/Glass";
import { Icon } from "@/components/Icon";
import { AppleMark, ArrowUpRight, RefreshCw, Server, Smartphone } from "@/components/icons";
import { ProviderIcon } from "@/components/ProviderIcon";
import { UsageRing } from "@/components/UsageRing";
import { type as size, useColors, useIsDark } from "@/lib/theme";
import type { WidgetUsageRing } from "@/widgets/types";
import { buildUsageWidgetSnapshot, hasAnyUsage } from "@/widgets/usageSnapshot";

const CLAUDE_USAGE_URL = "https://claude.ai/settings/usage";
const BOAT_USAGE_URL = "https://boat.dev/dashboard";

const WEEKLY_TICKS = [1 / 7, 2 / 7, 3 / 7, 4 / 7, 5 / 7, 6 / 7];
const SESSION_TICKS = [0.2, 0.4, 0.6, 0.8];
const MONTHLY_TICKS = [0.25, 0.5, 0.75];

const dollars = new Intl.NumberFormat(undefined, { style: "currency", currency: "USD" });
const clamp01 = (n: number) => Math.min(Math.max(Number.isFinite(n) ? n : 0, 0), 1);
const hoursText = (h: number) => (h < 10 ? h.toFixed(1) : Math.round(h).toString());

type LimitBar = {
  label: string;
  used: number;
  resetsAt?: number;
  windowMinutes?: number;
  resetNoun?: "reset" | "renewal";
  detail?: string;
  ticks?: number[];
  compactForecast?: string;
};

function monthEndFrom(since: number): { end: number; minutes: number } {
  const d = new Date(since);
  const end = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
  return { end, minutes: Math.round((end - since) / 60_000) };
}

function windowToLimit(label: string, w: UsageWindow, kind: "session" | "weekly", now: number, burn: { medianWeeklyPercentPerWindow: number; sampleCount: number } | null): LimitBar {
  const windowMinutes = w.windowMinutes ?? (kind === "session" ? SESSION_WINDOW_MINUTES : WEEKLY_WINDOW_MINUTES);
  const forecast = kind === "weekly" ? computeSessionForecast(w, burn, now) : null;
  const compactForecast =
    forecast?.estimatedSessionQuotasLeft != null
      ? `~${Number.isInteger(forecast.estimatedSessionQuotasLeft) ? forecast.estimatedSessionQuotasLeft : forecast.estimatedSessionQuotasLeft.toFixed(1)} sessions`
      : undefined;
  return {
    label,
    used: w.used,
    resetsAt: w.resetsAt,
    windowMinutes,
    resetNoun: "reset",
    ticks: kind === "session" ? SESSION_TICKS : WEEKLY_TICKS,
    ...(compactForecast ? { compactForecast } : {}),
  };
}

function compactPaceText(pace: ReturnType<typeof computeUsagePace>, detail: ReturnType<typeof formatPaceDetail> | null, limit: LimitBar): string | null {
  if (!pace || !detail) return limit.detail ?? null;
  if (!pace.willLastToReset) return detail.outlookLabel ?? detail.deltaLabel;
  if (limit.compactForecast) return `Lasts · ${limit.compactForecast}`;
  const rounded = Math.round(Math.abs(pace.deltaPercent));
  return detail.tone === "on_track" || rounded === 0 ? "On pace" : `Lasts · +${rounded}%`;
}

function barFillColor(used: number, tone: "reserve" | "on_track" | "warning" | "deficit" | undefined, dark: boolean, brand: string): string {
  if (used >= 0.9 || tone === "deficit") return dark ? "#f85149" : "#cf222e";
  if (tone === "warning") return dark ? "#f59e0b" : "#d97706";
  return brand;
}

function markerColor(tone: "reserve" | "on_track" | "warning" | "deficit", dark: boolean): string {
  if (tone === "deficit") return dark ? "#f85149" : "#cf222e";
  if (tone === "warning") return dark ? "#f59e0b" : "#d97706";
  return dark ? "#34d399" : "#17a857";
}

function ringCaption(ring: WidgetUsageRing, all: readonly WidgetUsageRing[]): string {
  const duplicated = all.filter((r) => r.label === ring.label).length > 1;
  return duplicated && ring.window ? `${ring.label} ${ring.window}` : ring.label;
}

function boatSummary(cloud: NonNullable<Usage["cloud"]>): string | null {
  const parts = [
    cloud.sandboxes && `${cloud.sandboxes.used}/${cloud.sandboxes.limit} sandboxes`,
    cloud.startsDay ? `${cloud.startsDay.used}/${cloud.startsDay.limit} today` : cloud.startsHour && `${cloud.startsHour.used}/${cloud.startsHour.limit} hr`,
    cloud.walletDollars !== undefined && dollars.format(cloud.walletDollars),
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

/**
 * Subscription and compute usage screen on iPhone:
 * - Top card: Apple-Battery-style circular gauges mirroring the iOS Home Screen Usage widget.
 * - Provider cards: clean 1-line-per-bar depletion bars with pace markers and reset countdowns.
 */
export function UsageScreen() {
  const c = useColors();
  const client = useDorksClient();
  const usage = useUsage();
  const [now, setNow] = useState(() => Date.now());
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);

  const onRefresh = async () => {
    if (refreshing) return;
    void Haptics.selectionAsync();
    setRefreshing(true);
    try {
      await client.refreshUsage(true);
      setNow(Date.now());
    } catch {
      // Keep last known snapshot on transient refresh failure.
    } finally {
      setRefreshing(false);
    }
  };

  const snapshot = buildUsageWidgetSnapshot(usage, now);
  const showClaude = !!(usage?.claude || usage?.connected?.claude);
  const showGoogle = !!(usage?.google || usage?.connected?.google);
  const showCompute = !!(usage?.cloud || usage?.runtimes?.kinds.some((k) => k.billing || k.minutes > 0));

  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      style={[s.root, { backgroundColor: c.background }]}
      contentContainerStyle={s.body}
      showsVerticalScrollIndicator={false}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} tintColor={c.muted} />}
    >
      {!usage ? (
        <ActivityIndicator style={s.spinner} color={c.muted} />
      ) : !hasAnyUsage(usage) ? (
        <View style={[s.card, { backgroundColor: c.card }]}>
          <Text style={[s.emptyText, { color: c.muted }]}>Usage updates automatically as your Claude and Antigravity workers run.</Text>
        </View>
      ) : (
        <>
          {snapshot.rings.length > 0 && <RingsOverviewCard rings={snapshot.rings} refreshing={refreshing} onRefresh={() => void onRefresh()} />}
          {showClaude && <ProviderCard name="Claude" provider="claude" snapshot={usage.claude} href={CLAUDE_USAGE_URL} emptyHint="Limits update automatically as your Claude workers run." now={now} />}
          {showGoogle && (
            <ProviderCard
              name="Antigravity"
              provider="antigravity"
              primaryGroupLabel="Gemini"
              snapshot={usage.google}
              emptyHint="Pull to refresh or run an Antigravity worker to read Google AI quotas."
              now={now}
            />
          )}
          {showCompute && <ComputeCard usage={usage} now={now} />}
        </>
      )}
    </ScrollView>
  );
}

function RingsOverviewCard({ rings, refreshing, onRefresh }: { rings: WidgetUsageRing[]; refreshing: boolean; onRefresh: () => void }) {
  const c = useColors();
  return (
    <View style={[s.card, { backgroundColor: c.card }]}>
      <View style={s.cardHeader}>
        <Text style={[s.cardTitle, { color: c.text }]}>At a glance</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Refresh usage"
          hitSlop={8}
          disabled={refreshing}
          onPress={onRefresh}
          style={({ pressed }) => [s.iconBtn, pressed && { opacity: 0.55 }, refreshing && { opacity: 0.4 }]}
        >
          <Glyph symbol="arrow.clockwise" icon={RefreshCw} size={15} color={c.muted} />
        </Pressable>
      </View>
      <View style={s.ringsRow}>
        {rings.map((ring) => (
          <View key={ring.id} style={s.ringCol}>
            <UsageRing ring={ring} size={rings.length <= 2 ? 62 : 54} strokeWidth={5} />
            <Text style={[s.ringPct, { color: c.text }]}>{ring.remainingPercent}%</Text>
            <Text numberOfLines={1} style={[s.ringLabel, { color: c.muted }]}>
              {ringCaption(ring, rings)}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}

function ProviderCard({
  name,
  provider,
  primaryGroupLabel,
  snapshot,
  href,
  emptyHint,
  now,
}: {
  name: string;
  provider: "claude" | "antigravity";
  primaryGroupLabel?: string;
  snapshot?: ProviderUsageSnapshot;
  href?: string;
  emptyHint: string;
  now: number;
}) {
  const c = useColors();
  const burn = snapshot?.sessionBurnWeeklyPct && snapshot.sessionBurnSamples ? { medianWeeklyPercentPerWindow: snapshot.sessionBurnWeeklyPct, sampleCount: snapshot.sessionBurnSamples } : null;

  const primaryLimits: LimitBar[] = [];
  if (snapshot?.session) primaryLimits.push(windowToLimit("5-hour", snapshot.session, "session", now, burn));
  if (snapshot?.weekly) primaryLimits.push(windowToLimit("Weekly", snapshot.weekly, "weekly", now, burn));

  return (
    <View style={[s.card, { backgroundColor: c.card }]}>
      <View style={s.cardHeader}>
        <View style={s.cardHeaderLeft}>
          <ProviderIcon provider={provider} size={16} />
          <Text style={[s.cardTitle, { color: c.text }]}>{name}</Text>
          {snapshot?.plan ? (
            <View style={[s.planPill, { backgroundColor: c.fill }]}>
              <Text style={[s.planPillText, { color: c.muted }]}>{snapshot.plan}</Text>
            </View>
          ) : null}
        </View>
        <View style={s.cardHeaderRight}>
          {snapshot?.updatedAt ? <Text style={[s.updatedText, { color: c.muted }]}>{formatUpdatedAgo(snapshot.updatedAt, now)}</Text> : null}
          {href ? (
            <Pressable
              accessibilityRole="link"
              accessibilityLabel={`Open ${name} usage`}
              hitSlop={8}
              onPress={() => void Linking.openURL(href)}
              style={({ pressed }) => [s.iconBtn, pressed && { opacity: 0.55 }]}
            >
              <Icon icon={ArrowUpRight} size={15} color={c.muted} />
            </Pressable>
          ) : null}
        </View>
      </View>

      <View style={[s.rule, { backgroundColor: c.hairline }]} />

      {primaryLimits.length > 0 ? (
        <View style={s.section}>
          {primaryGroupLabel ? <Text style={[s.groupLabel, { color: c.muted }]}>{primaryGroupLabel}</Text> : null}
          {primaryLimits.map((l) => (
            <DepletionBar key={l.label} limit={l} now={now} />
          ))}
        </View>
      ) : (
        <Text style={[s.emptyText, { color: c.muted }]}>{emptyHint}</Text>
      )}

      {snapshot?.extra?.map((group) => {
        const limits: LimitBar[] = [];
        if (group.session) limits.push(windowToLimit("5-hour", group.session, "session", now, null));
        if (group.weekly) limits.push(windowToLimit("Weekly", group.weekly, "weekly", now, null));
        if (!limits.length) return null;
        return (
          <View key={group.id}>
            <View style={[s.rule, { backgroundColor: c.hairline }]} />
            <View style={s.section}>
              <Text style={[s.groupLabel, { color: c.muted }]}>{group.label}</Text>
              {limits.map((l) => (
                <DepletionBar key={`${group.id}-${l.label}`} limit={l} now={now} />
              ))}
            </View>
          </View>
        );
      })}
    </View>
  );
}

function ComputeCard({ usage, now }: { usage: Usage; now: number }) {
  const c = useColors();
  const cloud = usage.cloud;
  const machine: LimitBar | undefined =
    cloud?.usedHours !== undefined && cloud.includedHours
      ? {
          label: "Machine time",
          used: cloud.blocked ? 1 : cloud.usedHours / cloud.includedHours,
          resetsAt: cloud.periodEnd,
          windowMinutes: MONTHLY_WINDOW_MINUTES,
          resetNoun: "renewal",
          ticks: MONTHLY_TICKS,
          detail: `${hoursText(cloud.usedHours)}/${hoursText(cloud.includedHours)}h`,
        }
      : undefined;
  const summary = cloud ? boatSummary(cloud) : null;
  const kinds = usage.runtimes?.kinds.filter((k) => k.billing || k.minutes > 0) ?? [];
  const runtimeWindow = usage.runtimes ? monthEndFrom(usage.runtimes.since) : undefined;

  return (
    <View style={[s.card, { backgroundColor: c.card }]}>
      <View style={s.cardHeader}>
        <View style={s.cardHeaderLeft}>
          <Icon icon={Server} size={16} color={c.muted} />
          <Text style={[s.cardTitle, { color: c.text }]}>Compute</Text>
        </View>
        {cloud ? (
          <Pressable
            accessibilityRole="link"
            accessibilityLabel="Open Boat usage"
            hitSlop={8}
            onPress={() => void Linking.openURL(BOAT_USAGE_URL)}
            style={({ pressed }) => [s.iconBtn, pressed && { opacity: 0.55 }]}
          >
            <Icon icon={ArrowUpRight} size={15} color={c.muted} />
          </Pressable>
        ) : null}
      </View>

      {cloud && (
        <>
          <View style={[s.rule, { backgroundColor: c.hairline }]} />
          <View style={s.section}>
            <Text style={[s.groupLabel, { color: c.muted }]}>Boat</Text>
            {cloud.blocked ? <Text style={[s.alertText, { color: c.danger }]}>{cloud.blocked}</Text> : null}
            {machine ? <DepletionBar limit={machine} now={now} /> : null}
            {summary ? <Text style={[s.metaLine, { color: c.muted }]}>{summary}</Text> : null}
          </View>
        </>
      )}

      {kinds.map((k) => (
        <View key={k.kind}>
          <View style={[s.rule, { backgroundColor: c.hairline }]} />
          <View style={s.section}>
            <View style={s.runtimeHeader}>
              <View style={s.cardHeaderLeft}>
                <Icon icon={k.kind === "mac" ? AppleMark : Smartphone} size={14} color={c.muted} />
                <Text style={[s.groupLabel, { color: c.muted }]}>{k.kind === "mac" ? "Mac Workers" : "iOS Simulators"}</Text>
              </View>
              {k.active.length > 0 ? (
                <Text style={[s.metaLine, { color: c.muted }]}>
                  {k.active.length}/{k.caps.concurrent} active
                </Text>
              ) : null}
            </View>
            {k.caps.monthlyMinutes > 0 ? (
              <DepletionBar
                limit={{
                  label: "Monthly cap",
                  used: k.minutes / k.caps.monthlyMinutes,
                  resetsAt: runtimeWindow?.end,
                  windowMinutes: runtimeWindow?.minutes,
                  resetNoun: "renewal",
                  ticks: MONTHLY_TICKS,
                  detail: `${k.minutes}/${k.caps.monthlyMinutes}m`,
                }}
                now={now}
              />
            ) : (
              <View style={s.kvRow}>
                <Text style={[s.metaLine, { color: c.muted }]}>This month</Text>
                <Text style={[s.kvVal, { color: c.text }]}>
                  {k.minutes} min · {dollars.format(k.usd)}
                </Text>
              </View>
            )}
          </View>
        </View>
      ))}
    </View>
  );
}

function resetTextFor(limit: LimitBar, now: number): string | undefined {
  if (!limit.resetsAt || limit.resetsAt <= now) return undefined;
  return `${limit.resetNoun === "renewal" ? "Renews" : "Resets"} ${formatCountdown(limit.resetsAt - now)}`;
}

function paceMarkerFor(pace: ReturnType<typeof computeUsagePace>, detail: ReturnType<typeof formatPaceDetail> | null, dark: boolean) {
  if (!pace || !detail || pace.expectedUsed < 0.03 || pace.expectedRemaining <= 0.02 || pace.expectedRemaining >= 0.98) return null;
  return { leftPct: pace.expectedRemaining * 100, color: markerColor(detail.tone, dark) };
}

function statusTextColor(tone: "reserve" | "on_track" | "warning" | "deficit" | undefined, dark: boolean, danger: string, muted: string): string {
  if (tone === "deficit") return danger;
  if (tone === "warning") return dark ? "#f59e0b" : "#d97706";
  return muted;
}

function DepletionTrack({ remaining, fill, ticks, paceMarker }: { remaining: number; fill: string; ticks?: number[]; paceMarker: { leftPct: number; color: string } | null }) {
  const c = useColors();
  const dark = useIsDark();
  return (
    <View style={[s.track, { backgroundColor: dark ? "rgba(255,255,255,0.10)" : "rgba(0,0,0,0.08)" }]}>
      <View style={s.trackClip}>
        <View style={[s.trackFill, { width: `${remaining * 100}%`, backgroundColor: fill }]} />
      </View>
      {ticks?.map((pos) => (
        <View key={pos} pointerEvents="none" style={[s.tick, { left: `${pos * 100}%`, backgroundColor: c.card }]} />
      ))}
      {paceMarker && (
        <View pointerEvents="none" style={[s.paceWrap, { left: `${paceMarker.leftPct}%`, backgroundColor: c.card }]}>
          <View style={[s.paceBar, { backgroundColor: paceMarker.color }]} />
        </View>
      )}
    </View>
  );
}

function DepletionBar({ limit, now }: { limit: LimitBar; now: number }) {
  const c = useColors();
  const dark = useIsDark();
  const used = clamp01(limit.used);
  const remaining = clamp01(1 - used);
  const remainingPct = Math.round(remaining * 100);
  const pace = limit.resetsAt ? computeUsagePace({ used, resetsAt: limit.resetsAt, windowMinutes: limit.windowMinutes }, now, limit.windowMinutes ?? WEEKLY_WINDOW_MINUTES) : null;
  const detail = pace ? formatPaceDetail(pace, { resetNoun: limit.resetNoun }) : null;
  const statusText = compactPaceText(pace, detail, limit);
  const resetText = resetTextFor(limit, now);
  const fill = barFillColor(used, detail?.tone, dark, c.brand);
  const statusColor = statusTextColor(detail?.tone, dark, c.danger, c.muted);

  return (
    <View style={s.barWrap}>
      <View style={s.barTop}>
        <Text numberOfLines={1} style={[s.barLabel, { color: c.text }]}>
          {limit.label}
        </Text>
        <Text style={[s.barPct, { color: c.text }]}>{remainingPct}% left</Text>
      </View>

      <DepletionTrack remaining={remaining} fill={fill} ticks={limit.ticks} paceMarker={paceMarkerFor(pace, detail, dark)} />

      {(statusText || resetText) && (
        <View style={s.barBottom}>
          <Text numberOfLines={1} style={[s.barMeta, { color: statusColor }]}>
            {statusText ?? ""}
          </Text>
          {resetText ? <Text style={[s.barMetaRight, { color: c.muted }]}>{resetText}</Text> : null}
        </View>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1 },
  body: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 32, gap: 14 },
  spinner: { paddingVertical: 32 },
  card: { borderRadius: 16, overflow: "hidden" },
  cardHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 16, paddingVertical: 12, gap: 8 },
  cardHeaderLeft: { flexDirection: "row", alignItems: "center", gap: 8, minWidth: 0, flexShrink: 1 },
  cardHeaderRight: { flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 0 },
  cardTitle: { fontSize: size.ui, fontWeight: "500" },
  planPill: { paddingHorizontal: 7, paddingVertical: 2, borderRadius: 5 },
  planPillText: { fontSize: 11.5, fontWeight: "500" },
  updatedText: { fontSize: 12, fontVariant: ["tabular-nums"] },
  iconBtn: { width: 28, height: 28, alignItems: "center", justifyContent: "center", marginRight: -4 },
  rule: { height: StyleSheet.hairlineWidth, marginHorizontal: 16 },
  section: { paddingHorizontal: 16, paddingVertical: 14, gap: 14 },
  groupLabel: { fontSize: 12.5, fontWeight: "500", marginBottom: -4 },
  emptyText: { paddingHorizontal: 16, paddingVertical: 16, fontSize: size.small, lineHeight: 19 },
  ringsRow: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-around", paddingHorizontal: 10, paddingTop: 2, paddingBottom: 16, gap: 6 },
  ringCol: { flex: 1, alignItems: "center", gap: 5 },
  ringPct: { fontSize: 14, fontWeight: "500", fontVariant: ["tabular-nums"], marginTop: 1 },
  ringLabel: { fontSize: 11.5, textAlign: "center" },
  barWrap: { gap: 7 },
  barTop: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 8 },
  barLabel: { fontSize: 14.5, fontWeight: "500", flexShrink: 1 },
  barPct: { fontSize: 14, fontVariant: ["tabular-nums"] },
  track: { height: 7, borderRadius: 3.5, width: "100%", position: "relative", justifyContent: "center" },
  trackClip: { height: "100%", width: "100%", borderRadius: 3.5, overflow: "hidden" },
  trackFill: { height: "100%", borderRadius: 3.5 },
  tick: { position: "absolute", top: 0, bottom: 0, width: 1.5, marginLeft: -0.75 },
  paceWrap: { position: "absolute", top: -2, bottom: -2, width: 5, marginLeft: -2.5, alignItems: "center", justifyContent: "center" },
  paceBar: { width: 2, height: "100%", borderRadius: 1 },
  barBottom: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 8 },
  barMeta: { fontSize: 12.5, fontVariant: ["tabular-nums"], flexShrink: 1 },
  barMetaRight: { fontSize: 12.5, fontVariant: ["tabular-nums"], flexShrink: 0 },
  metaLine: { fontSize: 12.5, fontVariant: ["tabular-nums"] },
  alertText: { fontSize: 12.5, lineHeight: 18 },
  runtimeHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  kvRow: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 8 },
  kvVal: { fontSize: 13, fontVariant: ["tabular-nums"] },
});

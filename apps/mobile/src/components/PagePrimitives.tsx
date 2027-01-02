import * as Haptics from "expo-haptics";
import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { Icon } from "@/components/Icon";
import { Search, X } from "@/components/icons";
import { type as size, useColors, useIsDark } from "@/lib/theme";

export type MainPage = "builds" | "plugins" | "automations" | "usage";

export type StatusTone = "running" | "success" | "warning" | "danger" | "idle";

/** Semantic status colours in light and dark mode, consistent with desktop settings/kit. */
export function toneColor(tone: StatusTone, c: ReturnType<typeof useColors>, dark: boolean): string {
  switch (tone) {
    case "running":
      return c.brand;
    case "success":
      return c.open;
    case "warning":
      return dark ? "#f59e0b" : "#b45309";
    case "danger":
      return c.danger;
    default:
      return c.subtle;
  }
}

/** 8pt semantic status dot for build, plugin, and automation rows. */
export function StatusDot({ tone, size: px = 8 }: { tone: StatusTone; size?: number }) {
  const c = useColors();
  const dark = useIsDark();
  const color = toneColor(tone, c, dark);
  return <View style={{ width: px, height: px, borderRadius: px / 2, backgroundColor: color }} />;
}

/** Pill search field styled for the center island (`c.card` on `c.island` canvas). */
export function PageSearchBar({ value, onChange, placeholder }: { value: string; onChange: (next: string) => void; placeholder: string }) {
  const c = useColors();
  return (
    <View style={[s.searchBox, { backgroundColor: c.card, borderColor: c.hairline }]}>
      <Icon icon={Search} size={16} color={c.muted} />
      <TextInput
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={c.muted}
        autoCorrect={false}
        autoCapitalize="none"
        returnKeyType="search"
        clearButtonMode="never"
        accessibilityLabel={placeholder}
        style={[s.searchInput, { color: c.text }]}
      />
      {value.length > 0 && (
        <Pressable accessibilityRole="button" accessibilityLabel="Clear search" hitSlop={10} onPress={() => onChange("")} style={[s.clearBtn, { backgroundColor: c.fill }]}>
          <Icon icon={X} size={12} color={c.muted} />
        </Pressable>
      )}
    </View>
  );
}

/** Native-feeling iOS segmented control (matches vault-item's kind switcher, scaled for page headers). */
export function SegmentedTabs<T extends string>({ options, value, onChange }: { options: readonly { id: T; label: string; count?: number }[]; value: T; onChange: (next: T) => void }) {
  const c = useColors();
  const dark = useIsDark();
  return (
    <View accessibilityRole="tablist" style={[s.segments, { backgroundColor: c.fill }]}>
      {options.map((opt) => {
        const active = opt.id === value;
        return (
          <Pressable
            key={opt.id}
            accessibilityRole="tab"
            accessibilityLabel={opt.label}
            accessibilityState={{ selected: active }}
            onPress={() => {
              if (!active) {
                void Haptics.selectionAsync();
                onChange(opt.id);
              }
            }}
            style={[s.segment, active && [s.segmentActive, { backgroundColor: dark ? "#1c1c1e" : "#ffffff" }]]}
          >
            <Text numberOfLines={1} style={[s.segmentText, { color: active ? c.text : c.muted }]}>
              {opt.label}
            </Text>
            {opt.count !== undefined && opt.count > 0 ? <Text style={[s.segmentCount, { color: active ? c.muted : c.subtle }]}>{opt.count}</Text> : null}
          </Pressable>
        );
      })}
    </View>
  );
}

/** Section header + rounded continuous card group for main panel pages. */
export function PageSection({ title, count, action, footer, children }: { title?: string; count?: number; action?: ReactNode; footer?: string; children: ReactNode }) {
  const c = useColors();
  const rows = (Array.isArray(children) ? children.flat() : [children]).filter(Boolean);
  return (
    <View style={s.section}>
      {(title || action) && (
        <View style={s.sectionHead}>
          <View style={s.sectionTitleWrap}>
            {title ? (
              <Text accessibilityRole="header" style={[s.sectionTitle, { color: c.muted }]}>
                {title}
              </Text>
            ) : null}
            {count !== undefined ? <Text style={[s.sectionCount, { color: c.subtle }]}>{count}</Text> : null}
          </View>
          {action}
        </View>
      )}
      {rows.length > 0 && (
        <View style={[s.card, { backgroundColor: c.card, borderColor: c.hairline }]}>
          {rows.map((row, i) => (
            <View key={i}>
              {i > 0 && <View style={[s.rule, { backgroundColor: c.hairline }]} />}
              {row}
            </View>
          ))}
        </View>
      )}
      {footer ? <Text style={[s.footer, { color: c.muted }]}>{footer}</Text> : null}
    </View>
  );
}

/** Quiet inline pill badge (e.g. Default, Secret, Build-time). */
export function QuietBadge({ label, tone = "idle" }: { label: string; tone?: StatusTone }) {
  const c = useColors();
  const dark = useIsDark();
  const tinted = tone !== "idle";
  const fg = tinted ? toneColor(tone, c, dark) : c.muted;
  const bg =
    tone === "danger"
      ? dark
        ? "rgba(248,113,113,0.14)"
        : "rgba(220,38,38,0.09)"
      : tone === "warning"
        ? dark
          ? "rgba(245,158,11,0.16)"
          : "rgba(180,83,9,0.1)"
        : tone === "success"
          ? dark
            ? "rgba(63,185,80,0.15)"
            : "rgba(26,127,55,0.1)"
          : tone === "running"
            ? dark
              ? "rgba(59,107,232,0.18)"
              : "rgba(59,107,232,0.1)"
            : c.fill;
  return (
    <View style={[s.badge, { backgroundColor: bg }]}>
      <Text numberOfLines={1} style={[s.badgeText, { color: fg }]}>
        {label}
      </Text>
    </View>
  );
}

/** Inline dismissible error banner inside a page or sheet. */
export function ErrorBanner({ message, onDismiss }: { message: string; onDismiss?: () => void }) {
  const c = useColors();
  const dark = useIsDark();
  return (
    <View style={[s.errorBanner, { backgroundColor: dark ? "rgba(248,113,113,0.14)" : "rgba(220,38,38,0.08)", borderColor: dark ? "rgba(248,113,113,0.28)" : "rgba(220,38,38,0.2)" }]}>
      <Text style={[s.errorText, { color: c.danger }]}>{message}</Text>
      {onDismiss && (
        <Pressable accessibilityRole="button" accessibilityLabel="Dismiss error" hitSlop={10} onPress={onDismiss}>
          <Icon icon={X} size={14} color={c.danger} />
        </Pressable>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  searchBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    height: 44,
    borderRadius: 22,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    fontSize: 16,
    paddingVertical: 0,
  },
  clearBtn: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
  },
  segments: {
    flexDirection: "row",
    borderRadius: 12,
    borderCurve: "continuous",
    padding: 3,
    gap: 2,
  },
  segment: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    height: 36,
    borderRadius: 9,
    borderCurve: "continuous",
  },
  segmentActive: {
    shadowColor: "#000000",
    shadowOpacity: 0.08,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 1 },
  },
  segmentText: {
    fontSize: 14.5,
    fontWeight: "500",
  },
  segmentCount: {
    fontSize: 13,
    fontVariant: ["tabular-nums"],
  },
  section: {
    gap: 8,
  },
  sectionHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 6,
    gap: 8,
  },
  sectionTitleWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexShrink: 1,
  },
  sectionTitle: {
    fontSize: 13.5,
    lineHeight: 18,
    fontWeight: "500",
  },
  sectionCount: {
    fontSize: 13,
    lineHeight: 18,
    fontVariant: ["tabular-nums"],
  },
  card: {
    borderRadius: 20,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  rule: {
    height: StyleSheet.hairlineWidth,
    marginLeft: 16,
  },
  footer: {
    fontSize: size.small,
    lineHeight: 18,
    paddingHorizontal: 6,
  },
  badge: {
    paddingHorizontal: 8,
    paddingVertical: 2.5,
    borderRadius: 8,
    borderCurve: "continuous",
  },
  badgeText: {
    fontSize: 12,
    lineHeight: 15,
    fontWeight: "500",
  },
  errorBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: 14,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
  },
  errorText: {
    flex: 1,
    fontSize: size.small,
    lineHeight: 18,
  },
});

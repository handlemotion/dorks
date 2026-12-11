import Check from "lucide-react-native/icons/check";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import type { SFSymbol } from "expo-symbols";
import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Glyph } from "@/components/Glass";
import type { LucideIcon } from "@/components/Icon";
import { type as size, useColors } from "@/lib/theme";

/**
 * Grouped rows on cards, as in a dork's Details and the account page: an optional heading above the card, hairlines between its rows,
 * an optional footnote under it.
 */
export function Group({ title, footer, bare, children }: { title?: string; footer?: ReactNode; bare?: boolean; children: ReactNode }) {
  const c = useColors();
  const rows = (Array.isArray(children) ? children.flat() : [children]).filter(Boolean);
  return (
    <View style={s.wrap}>
      {title ? (
        <Text accessibilityRole="header" style={[s.title, { color: c.muted }]}>
          {title}
        </Text>
      ) : null}
      {rows.length > 0 && (
        <View style={[s.group, { backgroundColor: c.card }]}>
          {rows.map((row, i) => (
            <View key={i}>
              {i > 0 && <View style={[s.rule, bare && s.bareRule, { backgroundColor: c.hairline }]} />}
              {row}
            </View>
          ))}
        </View>
      )}
      {footer ? typeof footer === "string" ? <Text style={[s.footer, { color: c.muted }]}>{footer}</Text> : footer : null}
    </View>
  );
}

/**
 * One row: a mark (an SF Symbol, or any `lead`), its label and an optional second line, then a value, a control (`right`), a tick or a
 * chevron. With `onPress` it is a button.
 */
export function Row({
  label,
  detail,
  value,
  symbol,
  icon,
  lead,
  right,
  onPress,
  selected,
  chevron,
  danger,
  muted,
  a11y,
}: {
  label: string;
  detail?: string;
  value?: string;
  symbol?: SFSymbol;
  icon?: LucideIcon;
  lead?: ReactNode;
  right?: ReactNode;
  onPress?: () => void;
  selected?: boolean;
  chevron?: boolean;
  danger?: boolean;
  muted?: boolean;
  a11y?: string;
}) {
  const c = useColors();
  const color = danger ? c.danger : muted ? c.muted : c.text;
  const mark = lead ?? (symbol && icon ? <Glyph symbol={symbol} icon={icon} size={18} color={color} /> : null);
  const body = (
    <>
      {mark ? <View style={s.lead}>{mark}</View> : null}
      <View style={s.text}>
        <Text numberOfLines={1} style={[s.label, { color }]}>
          {label}
        </Text>
        {detail ? (
          <Text numberOfLines={2} style={[s.detail, { color: c.muted }]}>
            {detail}
          </Text>
        ) : null}
      </View>
      {value ? (
        <Text numberOfLines={1} style={[s.value, { color: c.muted }]}>
          {value}
        </Text>
      ) : null}
      {right}
      {selected && <Glyph symbol="checkmark" icon={Check} size={15} color={c.brand} weight="semibold" />}
      {chevron && <Glyph symbol="chevron.right" icon={ChevronRight} size={12} color={c.subtle} weight="semibold" />}
    </>
  );
  if (!onPress)
    return (
      <View accessible={!right} accessibilityLabel={right ? undefined : (a11y ?? [label, detail, value].filter(Boolean).join(", "))} style={s.row}>
        {body}
      </View>
    );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={a11y ?? label}
      accessibilityState={selected !== undefined ? { selected } : undefined}
      onPress={onPress}
      style={({ pressed }) => [s.row, pressed && { backgroundColor: c.selected }]}
    >
      {body}
    </Pressable>
  );
}

const s = StyleSheet.create({
  wrap: { marginBottom: 16, gap: 6 },
  title: { fontSize: size.small, lineHeight: 18, paddingHorizontal: 16 },
  footer: { fontSize: size.small, lineHeight: 18, paddingHorizontal: 16 },
  group: { borderRadius: 16, overflow: "hidden" },
  rule: { height: StyleSheet.hairlineWidth, marginLeft: 50 },
  // Rows with no mark: the hairline starts with their text.
  bareRule: { marginLeft: 16 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 50, paddingHorizontal: 16, paddingVertical: 8 },
  lead: { width: 22, alignItems: "center", justifyContent: "center" },
  text: { flex: 1, minWidth: 0, gap: 2 },
  label: { fontSize: size.ui },
  detail: { fontSize: size.small, lineHeight: 18 },
  value: { fontSize: size.ui, maxWidth: "50%" },
});

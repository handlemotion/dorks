import type { SessionPr } from "@dorks/shared";
import * as Haptics from "expo-haptics";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { HeaderButton } from "@/components/HeaderChrome";
import { Icon, PrIcon } from "@/components/Icon";
import { X } from "@/components/icons";
import { prColor, useColors } from "@/lib/theme";

export type PrItem = Partial<SessionPr> & { url?: string; number?: number; state?: SessionPr["state"]; title?: string };

const isOpenPr = (pr: PrItem) => pr.state !== "merged" && pr.state !== "closed";

/** Sorts a worker's PRs with open PRs first (newest first within each group). */
export function sortPrs(list: PrItem[]): PrItem[] {
  const open = list.filter(isOpenPr).reverse();
  const rest = list.filter((pr) => !isOpenPr(pr)).reverse();
  return [...open, ...rest];
}

/**
 * Native page-sheet drawer listing every PR for the active worker, with open PRs on top.
 * Tapping a PR opens it directly in the Right Panel.
 */
export function PrSheet({ visible, prs, onPick, onClose }: { visible: boolean; prs: PrItem[]; onPick: (pr: PrItem) => void; onClose: () => void }) {
  const c = useColors();
  const { bottom } = useSafeAreaInsets();
  const open = prs.filter(isOpenPr);
  const rest = prs.filter((pr) => !isOpenPr(pr));

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View style={[s.root, { backgroundColor: c.island }]}>
        <View style={[s.header, { borderBottomColor: c.hairline }]}>
          <Text style={[s.title, { color: c.text }]}>Pull requests</Text>
          <HeaderButton label="Close pull requests" onPress={onClose}>
            <Icon icon={X} size={18} color={c.text} />
          </HeaderButton>
        </View>

        <ScrollView style={s.scroll} contentContainerStyle={[s.body, { paddingBottom: Math.max(bottom, 20) + 12 }]} alwaysBounceVertical={false} showsVerticalScrollIndicator={false}>
          {open.length > 0 && (
            <View style={s.section}>
              <Text style={[s.sectionLabel, { color: c.muted }]}>Open</Text>
              <View style={[s.card, { backgroundColor: c.fill }]}>
                {open.map((pr, i) => (
                  <PrRow key={pr.url ?? `open-${i}`} pr={pr} divider={i > 0} onPress={() => onPick(pr)} />
                ))}
              </View>
            </View>
          )}
          {rest.length > 0 && (
            <View style={s.section}>
              <Text style={[s.sectionLabel, { color: c.muted }]}>Merged & closed</Text>
              <View style={[s.card, { backgroundColor: c.fill }]}>
                {rest.map((pr, i) => (
                  <PrRow key={pr.url ?? `rest-${i}`} pr={pr} divider={i > 0} onPress={() => onPick(pr)} />
                ))}
              </View>
            </View>
          )}
        </ScrollView>
      </View>
    </Modal>
  );
}

function PrRow({ pr, divider, onPress }: { pr: PrItem; divider: boolean; onPress: () => void }) {
  const c = useColors();
  const stateLabel = pr.state === "merged" ? "Merged" : pr.state === "closed" ? "Closed" : "Open";
  const numberLabel = pr.number ? `#${pr.number}` : "PR";
  return (
    <View>
      {divider && <View style={[s.rule, { backgroundColor: c.hairline }]} />}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${numberLabel} ${pr.title ?? ""}`}
        onPress={() => {
          void Haptics.selectionAsync();
          onPress();
        }}
        style={({ pressed }) => [s.row, pressed && { backgroundColor: c.selected }]}
      >
        <View style={s.iconWrap}>
          <PrIcon state={pr.state} size={18} />
        </View>
        <View style={s.textWrap}>
          <Text numberOfLines={2} style={[s.prTitle, { color: c.text }]}>
            {pr.title || numberLabel}
          </Text>
          <View style={s.metaRow}>
            <Text style={[s.metaNumber, { color: prColor(c, pr.state) }]}>{numberLabel}</Text>
            <Text style={[s.metaDot, { color: c.subtle }]}>·</Text>
            <Text style={[s.metaState, { color: c.muted }]}>{stateLabel}</Text>
          </View>
        </View>
      </Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingLeft: 20,
    paddingRight: 14,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  title: { fontSize: 20, fontWeight: "600", letterSpacing: -0.3 },
  scroll: { flex: 1 },
  body: { paddingHorizontal: 16, paddingTop: 16, gap: 18 },
  section: { gap: 8 },
  sectionLabel: { fontSize: 14, fontWeight: "500", paddingHorizontal: 4 },
  card: { borderRadius: 16, borderCurve: "continuous", overflow: "hidden" },
  rule: { height: StyleSheet.hairlineWidth, marginLeft: 48 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 14, paddingVertical: 13 },
  iconWrap: { width: 22, alignItems: "center", justifyContent: "center" },
  textWrap: { flex: 1, minWidth: 0, gap: 2 },
  prTitle: { fontSize: 15.5, lineHeight: 20, fontWeight: "500" },
  metaRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  metaNumber: { fontSize: 13, fontWeight: "500", fontVariant: ["tabular-nums"] },
  metaDot: { fontSize: 13 },
  metaState: { fontSize: 13 },
});

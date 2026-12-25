import type { Dork } from "@dorks/client";
import * as Haptics from "expo-haptics";
import { useEffect, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { PressableScale } from "@/components/HeaderChrome";
import { Icon, PrIcon } from "@/components/Icon";
import { ChevronRight } from "@/components/icons";
import type { PrItem } from "@/components/PrSheet";
import { SessionThread } from "@/components/SessionThread";
import { SheetHeader } from "@/components/SheetChrome";
import { useNativeSheet } from "@/lib/sheetStore";
import { prColor, useColors, useIsDark } from "@/lib/theme";

function repoFromUrl(url?: string): string | undefined {
  if (!url) return undefined;
  const m = /github\.com\/([^/]+\/[^/]+)\/pull\//.exec(url);
  return m?.[1];
}

function stateLabel(state?: PrItem["state"]): string {
  switch (state) {
    case "merged":
      return "Merged";
    case "closed":
      return "Closed";
    default:
      return "Open";
  }
}

export type PrDetailSheetContentProps = {
  chat: Dork;
  panelKey: string;
  pr?: PrItem;
  onSelectSession: (id: string) => void;
  onClose: () => void;
};

/**
 * PRs tab page:
 * - Grey backdrop (`c.island`) with crisp white PR cards ordered open -> closed -> merged.
 * - Tapping a card opens the full PR view (diff, checks, comments) in a real native iOS `pageSheet`
 *   so swipe-to-dismiss and sheet presentation sit cleanly over the composer and bottom tabs.
 */
export function PrsTabPage({
  chat,
  prs,
  topInset,
  bottomInset,
  externalOpenKey,
  onClearExternalOpen,
  onSelectSession,
}: {
  chat: Dork;
  prs: PrItem[];
  topInset: number;
  bottomInset: number;
  externalOpenKey?: string;
  onClearExternalOpen?: () => void;
  onSelectSession: (id: string) => void;
}) {
  const c = useColors();
  const dark = useIsDark();
  const [expanded, setExpanded] = useState<{ key: string; pr?: PrItem } | null>(null);

  useEffect(() => {
    if (!externalOpenKey) return;
    const match = prs.find((pr, i) => `pr:${pr.url ?? i}` === externalOpenKey);
    setExpanded({ key: externalOpenKey, pr: match });
    onClearExternalOpen?.();
  }, [externalOpenKey, prs, onClearExternalOpen]);

  const cardBg = dark ? "#1c1c1e" : "#ffffff";

  return (
    <View style={[s.root, { backgroundColor: c.island }]}>
      <ScrollView style={s.scroll} contentContainerStyle={[s.list, { paddingTop: topInset + 10, paddingBottom: bottomInset + 20 }]} keyboardDismissMode="on-drag" showsVerticalScrollIndicator={false}>
        {prs.length === 0 ? (
          <View style={s.empty}>
            <Text style={[s.emptyText, { color: c.muted }]}>No pull requests yet.</Text>
          </View>
        ) : (
          prs.map((pr, index) => {
            const key = `pr:${pr.url ?? index}`;
            const accent = prColor(c, pr.state);
            const repo = repoFromUrl(pr.url);
            const number = pr.number ? `#${pr.number}` : "";
            const meta = [repo, number].filter(Boolean).join(" ");
            return (
              <PressableScale
                key={key}
                onPress={() => {
                  void Haptics.selectionAsync();
                  setExpanded({ key, pr });
                }}
                accessibilityLabel={pr.title || meta || "Pull request"}
                style={[s.card, { backgroundColor: cardBg, borderColor: c.border }]}
              >
                <View style={s.cardTop}>
                  <View style={s.stateRow}>
                    <PrIcon state={pr.state} size={15} />
                    <Text style={[s.stateText, { color: accent }]}>{stateLabel(pr.state)}</Text>
                  </View>
                  {meta ? (
                    <Text numberOfLines={1} style={[s.metaText, { color: c.muted }]}>
                      {meta}
                    </Text>
                  ) : null}
                </View>

                <Text numberOfLines={2} style={[s.title, { color: c.text }]}>
                  {pr.title || (pr.number ? `Pull request #${pr.number}` : "Pull request")}
                </Text>

                <View style={s.cardFooter}>
                  <Text style={[s.hintText, { color: c.muted }]}>View details, files & checks</Text>
                  <Icon icon={ChevronRight} size={14} color={c.muted} />
                </View>
              </PressableScale>
            );
          })
        )}
      </ScrollView>

      <PrDetailSheet chat={chat} expanded={expanded} onClose={() => setExpanded(null)} onSelectSession={onSelectSession} />
    </View>
  );
}

function PrDetailSheet({ chat, expanded, onClose, onSelectSession }: { chat: Dork; expanded: { key: string; pr?: PrItem } | null; onClose: () => void; onSelectSession: (id: string) => void }) {
  useNativeSheet("prDetail", "/sheet/pr-detail", !!expanded, {
    chat,
    panelKey: expanded?.key ?? "",
    pr: expanded?.pr,
    onSelectSession,
    onClose,
  });
  return null;
}

export function PrDetailSheetContent({ chat, panelKey, pr, onSelectSession, onClose }: PrDetailSheetContentProps) {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const headerTitle = pr?.number ? `PR #${pr.number}` : "Pull request";

  return (
    <View style={[s.sheetShell, { backgroundColor: c.island }]}>
      <SheetHeader title={headerTitle} closeLabel="Close pull request" onClose={onClose} />
      <View style={s.threadWrap}>
        <SessionThread
          key={`${chat.id}:${panelKey}`}
          id={chat.id}
          initialPanel={panelKey}
          insets={{ top: 0, bottom: Math.max(insets.bottom, 16) }}
          focused
          onSelectSession={(id) => {
            onClose();
            onSelectSession(id);
          }}
        />
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1 },
  scroll: { flex: 1 },
  list: { paddingHorizontal: 14, gap: 12 },
  empty: { paddingTop: 96, alignItems: "center" },
  emptyText: { fontSize: 15 },
  card: {
    borderRadius: 24,
    borderCurve: "continuous",
    paddingHorizontal: 16,
    paddingVertical: 14,
    gap: 8,
  },
  cardTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  stateRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  stateText: { fontSize: 13, fontWeight: "500" },
  metaText: { fontSize: 12.5, fontVariant: ["tabular-nums"], flexShrink: 1 },
  title: { fontSize: 15.5, lineHeight: 21, fontWeight: "500", letterSpacing: -0.15 },
  cardFooter: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingTop: 2 },
  hintText: { fontSize: 13 },
  sheetShell: { flex: 1 },
  threadWrap: { flex: 1 },
});

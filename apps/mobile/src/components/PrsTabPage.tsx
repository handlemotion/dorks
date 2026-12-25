import type { Dork } from "@dorks/client";
import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useState } from "react";
import { Modal, ScrollView, StyleSheet, Text, View } from "react-native";
import Animated, { ReduceMotion, useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { HEADER, HeaderButton, PressableScale, TopFade } from "@/components/HeaderChrome";
import { Icon, PrIcon } from "@/components/Icon";
import { ChevronRight, X } from "@/components/icons";
import type { PrItem } from "@/components/PrSheet";
import { SessionThread } from "@/components/SessionThread";
import { prColor, useColors, useIsDark } from "@/lib/theme";

const EXPAND_SPRING = { duration: 320, dampingRatio: 1, reduceMotion: ReduceMotion.System } as const;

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

/**
 * PRs tab page:
 * - Grey backdrop (`c.island`) with crisp white PR cards ordered open → closed → merged.
 * - Slightly less detailed than the full PR page; tapping a card scales up smoothly into
 *   the full PR view with a top-right Liquid Glass close button.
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

      <ExpandedPrModal chat={chat} expanded={expanded} onClose={() => setExpanded(null)} onSelectSession={onSelectSession} />
    </View>
  );
}

function ExpandedPrModal({ chat, expanded, onClose, onSelectSession }: { chat: Dork; expanded: { key: string; pr?: PrItem } | null; onClose: () => void; onSelectSession: (id: string) => void }) {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const progress = useSharedValue(0);

  useEffect(() => {
    if (expanded) {
      progress.set(0);
      progress.set(withSpring(1, EXPAND_SPRING));
    }
  }, [expanded, progress]);

  const handleClose = useCallback(() => {
    void Haptics.selectionAsync();
    progress.set(
      withTiming(0, { duration: 180 }, (finished) => {
        if (finished) scheduleOnRN(onClose);
      }),
    );
  }, [progress, onClose]);

  const cardStyle = useAnimatedStyle(() => {
    const p = progress.get();
    return {
      opacity: p,
      transform: [{ scale: 0.92 + 0.08 * p }],
    };
  });

  if (!expanded) return null;
  const headerTitle = expanded.pr?.number ? `PR #${expanded.pr.number}` : "Pull request";

  return (
    <Modal visible transparent animationType="none" onRequestClose={handleClose} statusBarTranslucent>
      <Animated.View style={[s.modalShell, { backgroundColor: c.island }, cardStyle]}>
        <SessionThread
          key={`${chat.id}:${expanded.key}`}
          id={chat.id}
          initialPanel={expanded.key}
          insets={{ top: insets.top + HEADER, bottom: insets.bottom + 16 }}
          focused
          onSelectSession={(id) => {
            onClose();
            onSelectSession(id);
          }}
        />
        <TopFade height={insets.top + HEADER + 24} />
        <View pointerEvents="box-none" style={[s.modalHeader, { top: insets.top }]}>
          <View style={s.modalHeaderSpacer} />
          <Text numberOfLines={1} style={[s.modalTitle, { color: c.text }]}>
            {headerTitle}
          </Text>
          <HeaderButton label="Close pull request" onPress={handleClose}>
            <Icon icon={X} size={18} color={c.text} />
          </HeaderButton>
        </View>
      </Animated.View>
    </Modal>
  );
}

const s = StyleSheet.create({
  root: { flex: 1 },
  scroll: { flex: 1 },
  list: { paddingHorizontal: 14, gap: 12 },
  empty: { paddingTop: 96, alignItems: "center" },
  emptyText: { fontSize: 15 },
  card: {
    borderRadius: 20,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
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
  modalShell: { flex: 1 },
  modalHeader: {
    position: "absolute",
    left: 0,
    right: 0,
    height: HEADER,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    gap: 10,
  },
  modalHeaderSpacer: { width: 44, height: 44 },
  modalTitle: { flex: 1, fontSize: 16.5, lineHeight: 21, fontWeight: "500", textAlign: "center", letterSpacing: -0.2 },
});

import type { SessionPr } from "@dorks/shared";
import { useDorksClient } from "@dorks/client/react";
import * as Haptics from "expo-haptics";
import { useEffect, useState } from "react";
import { ActivityIndicator, Alert, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { Gesture, GestureDetector, GestureHandlerRootView } from "react-native-gesture-handler";
import Animated, { Extrapolation, interpolate, useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { PressableScale } from "@/components/HeaderChrome";
import { Icon, PrIcon } from "@/components/Icon";
import { ArrowUp, Check, ChevronRight } from "@/components/icons";
import { SheetHeader } from "@/components/SheetChrome";
import { useNativeSheet } from "@/lib/sheetStore";
import { prColor, useColors } from "@/lib/theme";

export type PrItem = Partial<SessionPr> & { url?: string; number?: number; state?: SessionPr["state"]; title?: string };

const isOpenPr = (pr: PrItem) => pr.state !== "merged" && pr.state !== "closed";
const MAX_DOTS = 5;
const KNOB = 46;
const TRACK_PAD = 5;

/** Extracts `owner/repo` from a GitHub PR URL when present. */
function repoFromUrl(url?: string): string | undefined {
  if (!url) return undefined;
  const m = /github\.com\/([^/]+\/[^/]+)\/pull\//.exec(url);
  return m?.[1];
}

/** Returns a worker's open PRs only (newest first). */
export function openPrsOf(list: PrItem[]): PrItem[] {
  return list.filter(isOpenPr).reverse();
}

/** Sorts a worker's PRs: open on top, closed next, merged at the bottom (newest first within each group). */
export function sortPrs(list: PrItem[]): PrItem[] {
  const open = list.filter(isOpenPr).reverse();
  const closed = list.filter((pr) => pr.state === "closed").reverse();
  const merged = list.filter((pr) => pr.state === "merged").reverse();
  return [...open, ...closed, ...merged];
}

export type PrSheetContentProps = {
  chatId?: string;
  prs: PrItem[];
  onPick: (pr: PrItem) => void;
  onClose: () => void;
};

/**
 * Native iOS `formSheet` drawer for a worker's open PRs (backed by UISheetPresentationController):
 * - Root vertical ScrollView so react-native-screens sizes the sheet accurately and never collapses or blanks out.
 * - Measures the real floating sheet width via `onLayout` so horizontal paging aligns to the inset iOS 26 sheet.
 * - Wraps SlideToMerge in a local GestureHandlerRootView so pan gestures work reliably inside native modal sheets.
 */
export function PrSheet({ visible, ...rest }: PrSheetContentProps & { visible: boolean }) {
  useNativeSheet("prs", "/sheet/prs", visible && rest.prs.length > 0, rest);
  return null;
}

export function PrSheetContent({ chatId, prs, onPick, onClose }: PrSheetContentProps) {
  const c = useColors();
  const { bottom } = useSafeAreaInsets();
  const { width: screenWidth } = useWindowDimensions();
  const [sheetWidth, setSheetWidth] = useState(0);
  const pageWidth = sheetWidth > 0 ? sheetWidth : Math.max(280, screenWidth - 20);
  const [index, setIndex] = useState(0);
  const [sliding, setSliding] = useState(false);

  const safeIndex = Math.min(index, Math.max(0, prs.length - 1));
  const lead = prs[safeIndex];
  const headerTitle = prs.length === 1 ? (lead?.number ? `PR #${lead.number}` : "Pull request") : `Open PRs (${prs.length})`;

  return (
    <ScrollView
      style={[s.scroll, { backgroundColor: c.shell }]}
      contentContainerStyle={[s.content, { paddingBottom: Math.max(bottom, 16) + 12 }]}
      showsVerticalScrollIndicator={false}
      onLayout={(e) => {
        const w = Math.round(e.nativeEvent.layout.width);
        if (w > 0 && w !== sheetWidth) setSheetWidth(w);
      }}
    >
      <SheetHeader title={headerTitle} closeLabel="Close pull requests" onClose={onClose} />

      {prs.length > 1 && (
        <View style={s.topChrome}>
          <PrDots prs={prs} activeIndex={safeIndex} />
        </View>
      )}

      {prs.length === 1 && lead ? (
        <PrCardPage pr={lead} chatId={chatId} width={pageWidth} onSlidingChange={setSliding} onOpen={() => onPick(lead)} />
      ) : (
        <ScrollView
          horizontal
          pagingEnabled
          scrollEnabled={!sliding}
          showsHorizontalScrollIndicator={false}
          bounces={prs.length > 1}
          scrollEventThrottle={16}
          onMomentumScrollEnd={(e) => {
            const next = Math.round(e.nativeEvent.contentOffset.x / pageWidth);
            if (next !== safeIndex && next >= 0 && next < prs.length) {
              void Haptics.selectionAsync();
              setIndex(next);
            }
          }}
        >
          {prs.map((pr, i) => (
            <PrCardPage key={pr.url ?? `pr-${i}`} pr={pr} chatId={chatId} width={pageWidth} onSlidingChange={setSliding} onOpen={() => onPick(pr)} />
          ))}
        </ScrollView>
      )}
    </ScrollView>
  );
}

/** Shows at most 5 color-tinted dots centered around `activeIndex`, scaling edge dots when truncated. */
function PrDots({ prs, activeIndex }: { prs: PrItem[]; activeIndex: number }) {
  const c = useColors();
  const total = prs.length;
  let start = Math.max(0, activeIndex - 2);
  let end = Math.min(total, start + MAX_DOTS);
  if (end - start < MAX_DOTS) start = Math.max(0, end - MAX_DOTS);
  const window = prs.slice(start, end);

  return (
    <View style={s.dots} accessibilityLabel={`Pull request ${activeIndex + 1} of ${total}`}>
      {window.map((pr, offset) => {
        const realIdx = start + offset;
        const active = realIdx === activeIndex;
        const edgeTruncated = (offset === 0 && start > 0) || (offset === window.length - 1 && end < total);
        const dotSize = active ? 8 : edgeTruncated ? 5 : 6.5;
        return (
          <View
            key={pr.url ?? `dot-${realIdx}`}
            style={{
              width: dotSize,
              height: dotSize,
              borderRadius: dotSize / 2,
              backgroundColor: prColor(c, pr.state),
              opacity: active ? 1 : edgeTruncated ? 0.35 : 0.55,
            }}
          />
        );
      })}
    </View>
  );
}

function prCardMeta(pr: PrItem, mergedNow: boolean, c: ReturnType<typeof useColors>) {
  const open = isOpenPr(pr) && !mergedNow;
  const state = mergedNow ? "merged" : pr.state;
  const accentColor = pr.conflict && open ? c.closed : prColor(c, state);
  const num = pr.number ? `#${pr.number}` : "PR";
  const repo = repoFromUrl(pr.url);
  const stateBadge = state === "merged" ? "Merged" : state === "closed" ? "Closed" : pr.conflict ? "Conflicts" : "Open";
  const subtitle =
    state === "merged"
      ? "Merged into default branch"
      : pr.conflict && open
        ? "Resolve merge conflicts before merging"
        : pr.ship?.status === "watching"
          ? "Watching CI checks · Squash & merge"
          : "Squash & merge into main";
  return { open, state, accentColor, num, repo, stateBadge, subtitle };
}

function PrCardPage({ pr, chatId, width, onSlidingChange, onOpen }: { pr: PrItem; chatId?: string; width: number; onSlidingChange: (sliding: boolean) => void; onOpen: () => void }) {
  const c = useColors();
  const { actions } = useDorksClient();
  const [merging, setMerging] = useState(false);
  const [mergedNow, setMergedNow] = useState(false);

  const { open, state, accentColor, num, repo, stateBadge, subtitle } = prCardMeta(pr, mergedNow, c);

  const handleMerge = async () => {
    if (!chatId || merging || !open) return;
    setMerging(true);
    try {
      await actions.mergePullRequest(chatId, "squash", undefined, pr.url);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setMergedNow(true);
    } catch (e) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      Alert.alert("Could not merge PR", e instanceof Error ? e.message : String(e));
    } finally {
      setMerging(false);
    }
  };

  return (
    <View style={[s.page, { width }]}>
      <View style={[s.card, { backgroundColor: c.card }]}>
        <PressableScale onPress={onOpen} accessibilityLabel={`Inspect ${num}`} style={s.cardBody}>
          <View style={s.topMetaRow}>
            <View style={s.numBadge}>
              <PrIcon state={state} size={15} />
              <Text style={[s.metaNum, { color: accentColor }]}>{num}</Text>
              <View style={[s.statePill, { backgroundColor: c.fill }]}>
                <Text style={[s.statePillText, { color: accentColor }]}>{stateBadge}</Text>
              </View>
            </View>
            {repo && (
              <Text numberOfLines={1} style={[s.repoText, { color: c.muted }]}>
                {repo}
              </Text>
            )}
          </View>

          <Text numberOfLines={3} style={[s.prTitle, { color: c.text }]}>
            {pr.title || `Pull request ${num}`}
          </Text>

          <Text numberOfLines={2} style={[s.metaState, { color: pr.conflict && open ? c.closed : c.muted }]}>
            {subtitle}
          </Text>
        </PressableScale>

        <View style={[s.divider, { backgroundColor: c.hairline }]} />

        <PressableScale onPress={onOpen} accessibilityLabel={`View diff and checks for ${num}`} style={s.inspectRow}>
          <Text style={[s.inspectLink, { color: c.text }]}>View diff & checks</Text>
          <Icon icon={ChevronRight} size={15} color={c.muted} />
        </PressableScale>
      </View>

      {open && chatId ? (
        <GestureHandlerRootView>
          <SlideToMerge color={accentColor} merging={merging} disabled={!!pr.conflict} onSlidingChange={onSlidingChange} onMerge={() => void handleMerge()} />
        </GestureHandlerRootView>
      ) : (
        <PressableScale onPress={onOpen} accessibilityLabel={`View ${num}`} style={[s.viewBtn, { backgroundColor: c.card, borderColor: c.hairline }]}>
          {state === "merged" && <Icon icon={Check} size={16} color={c.merged} />}
          <Text style={[s.viewBtnText, { color: c.text }]}>{state === "merged" ? "Merged · View pull request" : "View pull request"}</Text>
        </PressableScale>
      )}
    </View>
  );
}

function SlideToMerge({
  color,
  merging,
  disabled,
  onSlidingChange,
  onMerge,
}: {
  color: string;
  merging: boolean;
  disabled: boolean;
  onSlidingChange: (sliding: boolean) => void;
  onMerge: () => void;
}) {
  const c = useColors();
  const [trackWidth, setTrackWidth] = useState(0);
  const maxX = Math.max(0, trackWidth - KNOB - TRACK_PAD * 2);
  const tx = useSharedValue(0);
  const armed = useSharedValue(false);

  const tickArmed = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
  };

  useEffect(() => {
    if (!merging) tx.set(withSpring(0, { damping: 22, stiffness: 260 }));
  }, [merging, tx]);

  const pan = Gesture.Pan()
    .enabled(!disabled && !merging && maxX > 0)
    .activeOffsetX(4)
    .onBegin(() => {
      "worklet";
      armed.set(false);
      scheduleOnRN(onSlidingChange, true);
    })
    .onUpdate((e) => {
      "worklet";
      const next = Math.max(0, Math.min(maxX, e.translationX));
      tx.set(next);
      const crossed = next >= maxX * 0.8;
      if (crossed && !armed.get()) {
        armed.set(true);
        scheduleOnRN(tickArmed);
      } else if (!crossed && armed.get()) {
        armed.set(false);
      }
    })
    .onEnd(() => {
      "worklet";
      if (tx.get() >= maxX * 0.8) {
        tx.set(withSpring(maxX, { damping: 22, stiffness: 260 }));
        scheduleOnRN(onMerge);
      } else {
        tx.set(withSpring(0, { damping: 22, stiffness: 260 }));
      }
    })
    .onFinalize(() => {
      "worklet";
      scheduleOnRN(onSlidingChange, false);
    });

  const knobStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: tx.get() }],
  }));

  const fillStyle = useAnimatedStyle(() => ({
    width: KNOB + tx.get(),
    opacity: maxX > 0 ? interpolate(tx.get(), [0, 12, maxX], [0, 0.28, 0.88], Extrapolation.CLAMP) : 0,
  }));

  const labelStyle = useAnimatedStyle(() => ({
    opacity: maxX > 0 ? interpolate(tx.get(), [0, maxX * 0.55], [1, 0], Extrapolation.CLAMP) : 1,
  }));

  return (
    <View onLayout={(e) => setTrackWidth(Math.round(e.nativeEvent.layout.width))} style={[s.track, { backgroundColor: c.card, borderColor: c.hairline, opacity: disabled ? 0.5 : 1 }]}>
      <Animated.View pointerEvents="none" style={[s.trackFill, { backgroundColor: color }, fillStyle]} />
      <Animated.Text pointerEvents="none" style={[s.trackLabel, { color: c.muted }, labelStyle]}>
        {merging ? "Merging…" : disabled ? "Resolve conflicts to merge" : "Slide to merge…"}
      </Animated.Text>
      <GestureDetector gesture={pan}>
        <Animated.View style={[s.knob, { backgroundColor: color }, knobStyle]}>
          {merging ? (
            <ActivityIndicator size="small" color="#ffffff" />
          ) : (
            <View style={s.arrowRight}>
              <Icon icon={ArrowUp} size={18} color="#ffffff" />
            </View>
          )}
        </Animated.View>
      </GestureDetector>
    </View>
  );
}

const s = StyleSheet.create({
  scroll: { flex: 1 },
  content: { flexGrow: 1 },
  topChrome: { alignItems: "center", paddingBottom: 12 },
  dots: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7, height: 10 },
  page: { paddingHorizontal: 16, gap: 14 },
  card: { borderRadius: 20, borderCurve: "continuous", overflow: "hidden" },
  cardBody: { paddingHorizontal: 16, paddingVertical: 15, gap: 8 },
  topMetaRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 },
  numBadge: { flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 },
  metaNum: { fontSize: 14, fontWeight: "500", fontVariant: ["tabular-nums"] },
  statePill: { paddingHorizontal: 8, height: 22, borderRadius: 11, justifyContent: "center" },
  statePillText: { fontSize: 12, fontWeight: "500" },
  repoText: { flexShrink: 1, minWidth: 0, fontSize: 13 },
  prTitle: { fontSize: 16.5, lineHeight: 22, fontWeight: "500", letterSpacing: -0.2 },
  metaState: { fontSize: 13.5, lineHeight: 19 },
  divider: { height: StyleSheet.hairlineWidth, marginLeft: 16 },
  inspectRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 48,
    paddingHorizontal: 16,
  },
  inspectLink: { fontSize: 15, fontWeight: "500" },
  track: {
    height: KNOB + TRACK_PAD * 2,
    borderRadius: (KNOB + TRACK_PAD * 2) / 2,
    borderWidth: StyleSheet.hairlineWidth,
    padding: TRACK_PAD,
    justifyContent: "center",
    overflow: "hidden",
  },
  trackFill: {
    position: "absolute",
    left: TRACK_PAD,
    top: TRACK_PAD,
    bottom: TRACK_PAD,
    borderRadius: KNOB / 2,
  },
  trackLabel: {
    position: "absolute",
    left: 0,
    right: 0,
    textAlign: "center",
    fontSize: 15,
    fontWeight: "500",
  },
  knob: {
    width: KNOB,
    height: KNOB,
    borderRadius: KNOB / 2,
    alignItems: "center",
    justifyContent: "center",
  },
  arrowRight: { transform: [{ rotate: "90deg" }] },
  viewBtn: {
    height: KNOB + TRACK_PAD * 2,
    borderRadius: (KNOB + TRACK_PAD * 2) / 2,
    borderWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  viewBtnText: { fontSize: 15, fontWeight: "500" },
});

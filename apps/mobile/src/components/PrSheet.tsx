import type { SessionPr } from "@dorks/shared";
import { useDorksClient } from "@dorks/client/react";
import * as Haptics from "expo-haptics";
import { useEffect, useState } from "react";
import { ActivityIndicator, Alert, Modal, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { Gesture, GestureDetector, GestureHandlerRootView } from "react-native-gesture-handler";
import Animated, { Extrapolation, interpolate, useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { GlassSurface, LIQUID } from "@/components/Glass";
import { PressableScale } from "@/components/HeaderChrome";
import { Icon, PrIcon } from "@/components/Icon";
import { ArrowUp, Check } from "@/components/icons";
import { prColor, useColors } from "@/lib/theme";

export type PrItem = Partial<SessionPr> & { url?: string; number?: number; state?: SessionPr["state"]; title?: string };

const isOpenPr = (pr: PrItem) => pr.state !== "merged" && pr.state !== "closed";
const MAX_DOTS = 5;
const KNOB = 46;
const TRACK_PAD = 5;

/** Returns a worker's open PRs only (newest first). */
export function openPrsOf(list: PrItem[]): PrItem[] {
  return list.filter(isOpenPr).reverse();
}

/** Sorts a worker's PRs with open PRs first (newest first within each group). */
export function sortPrs(list: PrItem[]): PrItem[] {
  const open = list.filter(isOpenPr).reverse();
  const rest = list.filter((pr) => !isOpenPr(pr)).reverse();
  return [...open, ...rest];
}

/**
 * Floating detached rounded bottom drawer for a worker's PRs:
 * - Detached from all screen edges with large continuous rounded corners.
 * - Up to 5 PR-state-tinted dots on top (centered on the active PR, truncating outer edges).
 * - Swipe left/right across the drawer to page through all PRs (open PRs first).
 * - Open PRs offer a tactile Slide-to-merge control; tapping the PR header opens full diff & checks in the Right Panel.
 */
export function PrSheet({ visible, chatId, prs, onPick, onClose }: { visible: boolean; chatId?: string; prs: PrItem[]; onPick: (pr: PrItem) => void; onClose: () => void }) {
  const c = useColors();
  const { bottom } = useSafeAreaInsets();
  const { width: screenWidth } = useWindowDimensions();
  const cardWidth = Math.max(280, screenWidth - 28);
  const [index, setIndex] = useState(0);
  const [sliding, setSliding] = useState(false);

  useEffect(() => {
    if (visible) {
      setIndex(0);
      setSliding(false);
    }
  }, [visible]);

  const safeIndex = Math.min(index, Math.max(0, prs.length - 1));

  const cardBody = (
    <View style={s.cardInner}>
      <View style={s.topChrome}>
        <View style={[s.grabber, { backgroundColor: c.hairline }]} />
        {prs.length > 1 && <PrDots prs={prs} activeIndex={safeIndex} />}
      </View>

      <ScrollView
        horizontal
        pagingEnabled
        scrollEnabled={!sliding}
        showsHorizontalScrollIndicator={false}
        bounces={prs.length > 1}
        scrollEventThrottle={16}
        onMomentumScrollEnd={(e) => {
          const next = Math.round(e.nativeEvent.contentOffset.x / cardWidth);
          if (next !== safeIndex && next >= 0 && next < prs.length) {
            void Haptics.selectionAsync();
            setIndex(next);
          }
        }}
      >
        {prs.map((pr, i) => (
          <PrCardPage key={pr.url ?? `pr-${i}`} pr={pr} chatId={chatId} width={cardWidth} onSlidingChange={setSliding} onOpen={() => onPick(pr)} />
        ))}
      </ScrollView>
    </View>
  );

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <GestureHandlerRootView style={s.modalRoot}>
        <Pressable accessibilityRole="button" accessibilityLabel="Dismiss pull requests" onPress={onClose} style={s.backdrop} />
        <View pointerEvents="box-none" style={[s.dock, { paddingBottom: Math.max(bottom - 14, 10) }]}>
          {LIQUID ? (
            <GlassSurface style={[s.card, { width: cardWidth, borderColor: c.border }]}>{cardBody}</GlassSurface>
          ) : (
            <View style={[s.card, { width: cardWidth, backgroundColor: c.card, borderColor: c.border }]}>{cardBody}</View>
          )}
        </View>
      </GestureHandlerRootView>
    </Modal>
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

function PrCardPage({ pr, chatId, width, onSlidingChange, onOpen }: { pr: PrItem; chatId?: string; width: number; onSlidingChange: (sliding: boolean) => void; onOpen: () => void }) {
  const c = useColors();
  const { actions } = useDorksClient();
  const [merging, setMerging] = useState(false);
  const [mergedNow, setMergedNow] = useState(false);

  const open = isOpenPr(pr) && !mergedNow;
  const state = mergedNow ? "merged" : pr.state;
  const num = pr.number ? `#${pr.number}` : "PR";
  const stateLabel = state === "merged" ? "Merged" : state === "closed" ? "Closed" : pr.conflict ? "Merge conflicts" : "Ready to merge";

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
      <PressableScale onPress={onOpen} accessibilityLabel={`Inspect ${num}`} style={s.pageHeader}>
        <View style={s.titleRow}>
          <PrIcon state={state} size={18} />
          <Text numberOfLines={1} style={[s.prTitle, { color: c.text }]}>
            {pr.title || num}
          </Text>
        </View>
        <View style={s.metaRow}>
          <Text style={[s.metaNum, { color: prColor(c, state) }]}>{num}</Text>
          <Text style={[s.metaDot, { color: c.subtle }]}>·</Text>
          <Text numberOfLines={1} style={[s.metaState, { color: pr.conflict && open ? c.closed : c.muted }]}>
            {stateLabel}
          </Text>
          <Text style={[s.metaDot, { color: c.subtle }]}>·</Text>
          <Text style={[s.inspectLink, { color: c.muted }]}>Inspect</Text>
        </View>
      </PressableScale>

      {open && chatId ? (
        <SlideToMerge merging={merging} disabled={!!pr.conflict} onSlidingChange={onSlidingChange} onMerge={() => void handleMerge()} />
      ) : (
        <PressableScale onPress={onOpen} accessibilityLabel={`View ${num}`} style={[s.viewBtn, { backgroundColor: c.fill, borderColor: c.hairline }]}>
          {state === "merged" && <Icon icon={Check} size={16} color={c.merged} />}
          <Text style={[s.viewBtnText, { color: c.text }]}>{state === "merged" ? "Merged · View pull request" : "View pull request"}</Text>
        </PressableScale>
      )}
    </View>
  );
}

function SlideToMerge({ merging, disabled, onSlidingChange, onMerge }: { merging: boolean; disabled: boolean; onSlidingChange: (sliding: boolean) => void; onMerge: () => void }) {
  const c = useColors();
  const [trackWidth, setTrackWidth] = useState(0);
  const maxX = Math.max(0, trackWidth - KNOB - TRACK_PAD * 2);
  const tx = useSharedValue(0);

  useEffect(() => {
    if (!merging) tx.set(withSpring(0, { damping: 22, stiffness: 260 }));
  }, [merging, tx]);

  const pan = Gesture.Pan()
    .enabled(!disabled && !merging && maxX > 0)
    .activeOffsetX(4)
    .onBegin(() => {
      "worklet";
      scheduleOnRN(onSlidingChange, true);
    })
    .onUpdate((e) => {
      "worklet";
      tx.set(Math.max(0, Math.min(maxX, e.translationX)));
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

  const labelStyle = useAnimatedStyle(() => ({
    opacity: maxX > 0 ? interpolate(tx.get(), [0, maxX * 0.55], [1, 0], Extrapolation.CLAMP) : 1,
  }));

  return (
    <View onLayout={(e) => setTrackWidth(Math.round(e.nativeEvent.layout.width))} style={[s.track, { backgroundColor: c.fill, borderColor: c.hairline, opacity: disabled ? 0.5 : 1 }]}>
      <Animated.Text pointerEvents="none" style={[s.trackLabel, { color: c.muted }, labelStyle]}>
        {merging ? "Merging…" : disabled ? "Resolve conflicts to merge" : "Slide to merge…"}
      </Animated.Text>
      <GestureDetector gesture={pan}>
        <Animated.View style={[s.knob, { backgroundColor: c.merge }, knobStyle]}>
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
  modalRoot: { flex: 1, justifyContent: "flex-end" },
  backdrop: { ...StyleSheet.absoluteFill, backgroundColor: "rgba(0,0,0,0.45)" },
  dock: { alignItems: "center", paddingHorizontal: 14 },
  card: {
    borderRadius: 30,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  cardInner: { paddingTop: 10, paddingBottom: 16 },
  topChrome: { alignItems: "center", gap: 10, paddingBottom: 10 },
  grabber: { width: 36, height: 4, borderRadius: 2 },
  dots: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7, height: 10 },
  page: { paddingHorizontal: 18, gap: 16 },
  pageHeader: { gap: 5 },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 9 },
  prTitle: { flex: 1, minWidth: 0, fontSize: 17, lineHeight: 22, fontWeight: "600", letterSpacing: -0.2 },
  metaRow: { flexDirection: "row", alignItems: "center", gap: 6, paddingLeft: 27 },
  metaNum: { fontSize: 13.5, fontWeight: "600", fontVariant: ["tabular-nums"] },
  metaDot: { fontSize: 13.5 },
  metaState: { fontSize: 13.5, flexShrink: 1 },
  inspectLink: { fontSize: 13.5, fontWeight: "500" },
  track: {
    height: KNOB + TRACK_PAD * 2,
    borderRadius: (KNOB + TRACK_PAD * 2) / 2,
    borderWidth: StyleSheet.hairlineWidth,
    padding: TRACK_PAD,
    justifyContent: "center",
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

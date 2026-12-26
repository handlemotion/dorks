import { ArrowDown } from "@/components/icons";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Keyboard, StyleSheet, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { KeyboardController, useKeyboardHandler, useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import Animated, { Easing, Extrapolation, interpolate, useAnimatedStyle, useDerivedValue, useSharedValue, withTiming, type SharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { BOTTOM_TABS_HEIGHT } from "@/components/ChatBottomTabs";
import { useBarInset } from "@/components/FloatingBar";
import { BottomFade, PressableScale } from "@/components/HeaderChrome";
import { Icon } from "@/components/Icon";
import { useMessageMenu } from "@/lib/messageMenu";
import { closePhotoSheet, subscribePhotoSheetHeight, type PhotoSheetHeightEvent } from "@/lib/photos";
import { useColors, useIsDark } from "@/lib/theme";

export type DrawerPanGesture = ReturnType<typeof Gesture.Pan>;

const KeyboardOpenContext = createContext(false);
const DockProgressContext = createContext<SharedValue<number> | null>(null);
const DockLiftContext = createContext<SharedValue<number> | null>(null);
type ComposerExpandContextValue = {
  progress: SharedValue<number>;
  setPinnedOpen: (pinned: boolean) => void;
};
const ComposerExpandContext = createContext<ComposerExpandContextValue | null>(null);

/** Whether either the software keyboard or the docked photo tray is currently open over the active ChatPage. */
export function useKeyboardOpen(): boolean {
  return useContext(KeyboardOpenContext);
}

/** UI-thread 0..1 progress of the active bottom dock (software keyboard or photo tray), shared by composer and bottom tabs. */
export function useDockProgress(): SharedValue<number> | null {
  return useContext(DockProgressContext);
}

/** UI-thread upward lift (pt >= 0) of the active bottom dock, for native pages that glide content alongside the keyboard. */
export function useDockLift(): SharedValue<number> | null {
  return useContext(DockLiftContext);
}

/** Unified UI-thread 0..1 expansion of the composer pill (max of dockProgress and pinned draft/attachments). */
export function useComposerExpand(): ComposerExpandContextValue | null {
  return useContext(ComposerExpandContext);
}

/** Matches UIKit's native iOS keyboard animation curve. */
export const IOS_KEYBOARD_EASING = Easing.bezier(0.38, 0.7, 0.125, 1);

/** Collapsed single-line composer pill height (pt). */
export const COMPOSER_COLLAPSED_HEIGHT = 48;
/** Vertical travel (pt) between the collapsed 1-line pill and the expanded 2-row composer card. */
export const COMPOSER_COLLAPSE_SHIFT = 46;
/** Expanded 1-line composer card height (pt). */
const COMPOSER_EXPANDED_HEIGHT = COMPOSER_COLLAPSED_HEIGHT + COMPOSER_COLLAPSE_SHIFT;

/** The composer's clearance over the home indicator: the bottom inset less what the indicator itself leaves free. */
const INDICATOR_SLACK = 16;
/** The gap under the composer, over the indicator, keyboard, or photo tray. */
const GAP = 10;
/** The scroll-to-end button's gap over the composer. */
const JUMP_GAP = 10;

/** How far the thread's content must keep clear of the floating chrome: the bar at the top, the composer at the bottom. */
export type ChatInsets = { top: number; bottom: number; edgeBottom?: number };

/**
 * The keyboard/tray dock as the thread needs it, once per change (not per frame): its height over the screen's bottom edge, how much
 * higher the composer rides with it (the dock less the room the composer keeps under it for the home indicator), and how long it moves.
 */
export type ChatKeyboard = { height: number; lift: number; duration: number };

/**
 * A chat, edge to edge: the thread fills the screen and scrolls under the floating bar and the floating composer. The thread softens
 * itself under both with iOS's soft scroll edge (apps/web/src/phone/edges.tsx), so nothing is painted here. The thread is never
 * resized. The composer rides the keyboard and photo tray from a single unified UI-thread transform (`max(kbHeight, trayHeight)`),
 * so keyboard ↔ photo tray handoffs never double-lift, never dip, and never flash the bottom tabs.
 */
export function ChatPage({
  background,
  bar,
  topInset,
  gesture,
  composer,
  bottomTabs,
  bottomFade,
  floatingLeft,
  jump,
  onKeyboard,
  children,
}: {
  background: string;
  bar?: ReactNode;
  /** Override top inset when a solid header sits above ChatPage (e.g. inside the full-height island). */
  topInset?: number;
  /** Optional drawer swipe gesture applied only to the thread viewport, never over the composer. */
  gesture?: DrawerPanGesture;
  composer: ReactNode;
  /** Optional 4-tab bar rendered directly under the composer, hidden when the keyboard or photo tray is open. */
  bottomTabs?: ReactNode;
  /** Renders a soft native blur+fade veil behind the composer and bottom tabs. */
  bottomFade?: boolean;
  /** Optional pill floating above the composer on the right (e.g. open PRs indicator), riding with the dock. */
  floatingLeft?: ReactNode;
  jump?: { shown: boolean; onPress: () => void };
  onKeyboard?: (keyboard: ChatKeyboard) => void;
  children: (insets: ChatInsets) => ReactNode;
}) {
  const c = useColors();
  const defaultTop = useBarInset();
  const top = topInset ?? defaultTop;
  // The one source of the bottom safe area: the composer keeps `rest` under it with the dock down and gives it back as it rises.
  const { bottom } = useSafeAreaInsets();
  const rest = Math.max(bottom - INDICATOR_SLACK, 0);
  const tabsH = bottomTabs ? TABS_SLOT_HEIGHT : 0;
  const baseBottom = rest + tabsH;
  // Constant resting bottom inset (collapsed single-line pill + tabs + safe area): never shifts during keyboard/tray animations.
  const restingBottom = baseBottom + GAP + COMPOSER_COLLAPSED_HEIGHT;

  // Measured height of the expanded composer container (text field + attachments + footer) without triggering React re-renders.
  const composerHeightRef = useRef(COMPOSER_EXPANDED_HEIGHT);
  const pinnedOpenRef = useRef(false);

  // Unified UI-thread dock values: native keyboard (from KeyboardProvider) + native photo tray (from PhotoPickerModule).
  const { height: kbNegHeight, progress: kbProgress } = useReanimatedKeyboardAnimation();
  const trayHeight = useSharedValue(0);
  const trayProgress = useSharedValue(0);
  // Holds dockProgress at 1 during the brief photo-tray → keyboard handoff so bottom tabs never peek mid-transition.
  const handoffHold = useSharedValue(0);
  const pinnedOpenSV = useSharedValue(0);

  const dockProgress = useDerivedValue(() => Math.max(kbProgress.get(), trayProgress.get(), handoffHold.get()));
  const composerExpand = useDerivedValue(() => Math.max(dockProgress.get(), pinnedOpenSV.get()));
  const dockLift = useDerivedValue(() => {
    const kbH = Math.max(0, -kbNegHeight.get());
    const tH = Math.max(0, trayHeight.get());
    const h = Math.max(kbH, tH);
    const p = dockProgress.get();
    const offset = interpolate(p, [0, 1], [0, baseBottom], Extrapolation.CLAMP);
    return Math.max(0, h - offset);
  });

  const dockLiftStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: -dockLift.get() }],
  }));

  const expandOffsetStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: interpolate(composerExpand.get(), [0, 1], [COMPOSER_COLLAPSE_SHIFT, 0], Extrapolation.CLAMP) }],
  }));

  // Independent JS state refs for keyboard and photo tray so one closing never clobbers the other.
  const kbOpenRef = useRef(Keyboard.isVisible());
  const kbTargetHeightRef = useRef(0);
  const trayOpenRef = useRef(false);
  const trayTargetHeightRef = useRef(0);
  const handoffToKeyboardRef = useRef(false);
  const lastSentLiftRef = useRef(0);
  const dockOpenListeners = useRef(new Set<(open: boolean) => void>());
  const handler = useRef(onKeyboard);
  useEffect(() => {
    handler.current = onKeyboard;
  });

  const emitDockState = useCallback(
    (duration: number, reconcileOnly = false) => {
      const open = kbOpenRef.current || trayOpenRef.current;
      for (const notify of dockOpenListeners.current) notify(open);
      const effectiveHeight = Math.max(kbTargetHeightRef.current, trayTargetHeightRef.current);
      const expanded = open || pinnedOpenRef.current;
      const composerExtra = expanded ? Math.max(0, composerHeightRef.current - COMPOSER_COLLAPSED_HEIGHT) : 0;
      const effectiveLift = Math.max(0, effectiveHeight - baseBottom) + composerExtra;
      if (reconcileOnly && Math.abs(effectiveLift - lastSentLiftRef.current) <= 1) return;
      lastSentLiftRef.current = effectiveLift;
      handler.current?.({ height: effectiveHeight, lift: effectiveLift, duration });
    },
    [baseBottom],
  );

  const setPinnedOpen = useCallback(
    (pinned: boolean) => {
      if (pinnedOpenRef.current === pinned) return;
      pinnedOpenRef.current = pinned;
      pinnedOpenSV.set(withTiming(pinned ? 1 : 0, { duration: 250, easing: IOS_KEYBOARD_EASING }));
      // When the dock is closed, toggling draft/attachments expands or collapses the composer pill in place.
      if (!kbOpenRef.current && !trayOpenRef.current) {
        emitDockState(250, false);
      }
    },
    [pinnedOpenSV, emitDockState],
  );

  const handleComposerLayout = useCallback(
    (nextRaw: number) => {
      const next = Math.round(nextRaw);
      if (next <= 0 || Math.abs(next - composerHeightRef.current) <= 1) return;
      composerHeightRef.current = next;
      // Only glide the transcript if the composer is currently expanded (multiline text or attachments growing/shrinking).
      if (kbOpenRef.current || trayOpenRef.current || pinnedOpenRef.current) {
        emitDockState(180, true);
      }
    },
    [emitDockState],
  );

  const composerExpandContext = useMemo<ComposerExpandContextValue>(() => ({ progress: composerExpand, setPinnedOpen }), [composerExpand, setPinnedOpen]);

  const onKeyboardStart = useCallback(
    (nextHeight: number, duration: number) => {
      const opening = nextHeight > 0;
      kbOpenRef.current = opening;
      kbTargetHeightRef.current = nextHeight;
      if (opening && trayOpenRef.current) {
        handoffToKeyboardRef.current = true;
        closePhotoSheet();
      }
      emitDockState(duration, false);
    },
    [emitDockState],
  );

  const onKeyboardEnd = useCallback(
    (finalHeight: number) => {
      const open = finalHeight > 0;
      kbOpenRef.current = open;
      kbTargetHeightRef.current = finalHeight;
      if (handoffToKeyboardRef.current) {
        handoffToKeyboardRef.current = false;
        trayOpenRef.current = false;
        trayTargetHeightRef.current = 0;
      }
      emitDockState(0, true);
    },
    [emitDockState],
  );

  useKeyboardHandler(
    {
      onStart: (e) => {
        "worklet";
        const ms = e.duration || 250;
        if (e.height > 0 && trayProgress.get() > 0) {
          // Photo tray → keyboard handoff: keep dockProgress pinned at 1 and glide trayHeight smoothly to keyboard height.
          handoffHold.set(1);
          trayHeight.set(withTiming(e.height, { duration: ms, easing: IOS_KEYBOARD_EASING }));
        }
        scheduleOnRN(onKeyboardStart, e.height, ms);
      },
      onEnd: (e) => {
        "worklet";
        handoffHold.set(0);
        if (e.height > 0 && trayProgress.get() > 0) {
          // Handoff complete: keyboard now owns the lift, so clear tray values invisibly.
          trayHeight.set(0);
          trayProgress.set(0);
        }
        scheduleOnRN(onKeyboardEnd, e.height);
      },
    },
    [onKeyboardStart, onKeyboardEnd, trayHeight, trayProgress, handoffHold],
  );

  // Track native photo tray height changes (presentation, interactive swipe-down drag, cancel, and dismiss).
  useEffect(() => {
    return subscribePhotoSheetHeight((event: PhotoSheetHeightEvent) => {
      const { height: nextH, duration, interactive, fullHeight } = event;
      const nextProgress = fullHeight > 0 ? Math.min(1, Math.max(0, nextH / fullHeight)) : nextH > 0 ? 1 : 0;

      if (interactive) {
        // Frame-by-frame interactive swipe-down: update UI-thread shared values directly with zero React state updates.
        trayHeight.set(nextH);
        trayProgress.set(nextProgress);
        return;
      }

      if (nextH === 0 && handoffToKeyboardRef.current) {
        // Dismiss was triggered by keyboard opening; keyboard handoff owns the glide to kbHeight.
        trayOpenRef.current = false;
        trayTargetHeightRef.current = 0;
        return;
      }

      const wasOpen = trayOpenRef.current;
      trayOpenRef.current = nextH > 0;
      trayTargetHeightRef.current = nextH;

      if (nextH > 0 && kbOpenRef.current && !wasOpen) {
        // Keyboard → photo tray handoff: seed trayHeight from the current keyboard height and keep trayProgress at 1
        // so the composer glides directly from keyboard height to tray height with zero dip or tab flicker.
        const startH = Math.max(trayHeight.get(), kbTargetHeightRef.current);
        trayHeight.set(startH);
        trayProgress.set(1);
        trayHeight.set(duration > 0 ? withTiming(nextH, { duration, easing: IOS_KEYBOARD_EASING }) : nextH);
      } else if (duration > 0) {
        trayHeight.set(withTiming(nextH, { duration, easing: IOS_KEYBOARD_EASING }));
        trayProgress.set(withTiming(nextProgress, { duration, easing: IOS_KEYBOARD_EASING }));
      } else {
        trayHeight.set(nextH);
        trayProgress.set(nextProgress);
      }

      emitDockState(duration, false);
    });
  }, [trayHeight, trayProgress, emitDockState]);

  const dismiss = useCallback(() => {
    Keyboard.dismiss();
    void KeyboardController.dismiss();
    if (trayOpenRef.current) closePhotoSheet();
  }, []);

  // A message's focus menu covers the thread: the composer fades so the thread's blur reaches the screen's edge.
  const menu = useMessageMenu();
  const content = children({ top, bottom: restingBottom + (floatingLeft ? 46 : 0), edgeBottom: restingBottom });

  return (
    <DockLiftContext value={dockLift}>
      <View style={[s.fill, { backgroundColor: background }]}>
        {gesture ? (
          <GestureDetector gesture={gesture}>
            <View style={s.fill}>{content}</View>
          </GestureDetector>
        ) : (
          content
        )}
        <Animated.View style={[StyleSheet.absoluteFill, dockLiftStyle]} pointerEvents="box-none">
          <View style={s.dockColumn} pointerEvents="box-none">
            {(jump || floatingLeft) && (
              <Animated.View style={[s.aboveComposer, expandOffsetStyle]} pointerEvents="box-none">
                <JumpOverlay jump={jump} menu={menu} color={c.text} />
                {floatingLeft && (
                  <Animated.View
                    pointerEvents={!menu ? "box-none" : "none"}
                    accessibilityElementsHidden={menu}
                    importantForAccessibility={!menu ? "auto" : "no-hide-descendants"}
                    style={[s.floatingLeft, s.fade, { opacity: menu ? 0 : 1 }]}
                  >
                    {floatingLeft}
                  </Animated.View>
                )}
              </Animated.View>
            )}
            <KeyboardOpenScope listeners={dockOpenListeners} onDismiss={dismiss} dockProgress={dockProgress} composerExpand={composerExpandContext}>
              <Animated.View
                pointerEvents={menu ? "none" : "box-none"}
                accessibilityElementsHidden={menu}
                importantForAccessibility={menu ? "no-hide-descendants" : "auto"}
                style={[s.fade, { paddingBottom: baseBottom + GAP, opacity: menu ? 0 : 1 }]}
              >
                {bottomFade && <BottomFade style={expandOffsetStyle} />}
                <View pointerEvents="box-none" onLayout={(e) => handleComposerLayout(e.nativeEvent.layout.height)}>
                  {composer}
                </View>
              </Animated.View>
            </KeyboardOpenScope>
          </View>
        </Animated.View>
        {bottomTabs && <BottomTabsOverlay listeners={dockOpenListeners} dockProgress={dockProgress} bottom={rest + GAP} hidden={menu} tabs={bottomTabs} />}
        {bar}
      </View>
    </DockLiftContext>
  );
}

const JUMP_SIZE = 36;

function JumpOverlay({ jump, menu, color }: { jump?: { shown: boolean; onPress: () => void }; menu: boolean; color: string }) {
  const dark = useIsDark();
  if (!jump) return null;
  const visible = jump.shown && !menu;
  const circle = {
    width: JUMP_SIZE,
    height: JUMP_SIZE,
    borderRadius: JUMP_SIZE / 2,
    alignItems: "center" as const,
    justifyContent: "center" as const,
    backgroundColor: dark ? "#1c1c1e" : "#ffffff",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: dark ? "rgba(255,255,255,0.1)" : "rgba(0,0,0,0.07)",
  };
  return (
    <Animated.View
      pointerEvents={visible ? "box-none" : "none"}
      accessibilityElementsHidden={!visible}
      importantForAccessibility={visible ? "auto" : "no-hide-descendants"}
      style={[s.jump, s.fade, { opacity: visible ? 1 : 0 }]}
    >
      <PressableScale accessibilityLabel="Scroll to latest" hitSlop={8} onPress={jump.onPress} style={circle}>
        <Icon icon={ArrowDown} size={16} color={color} />
      </PressableScale>
    </Animated.View>
  );
}

const TABS_SLOT_HEIGHT = BOTTOM_TABS_HEIGHT + 6;

/**
 * Out-of-flow bottom tabs overlay: fixed height at the bottom edge, animated strictly with GPU opacity + translateY so opening or
 * closing the keyboard/photo tray never runs a Yoga layout pass on the composer or tabs.
 */
function BottomTabsOverlay({
  listeners,
  dockProgress,
  bottom,
  hidden,
  tabs,
}: {
  listeners: React.RefObject<Set<(open: boolean) => void>>;
  dockProgress: SharedValue<number>;
  bottom: number;
  hidden: boolean;
  tabs: ReactNode;
}) {
  const [open, setOpen] = useState(() => Keyboard.isVisible());
  useEffect(() => {
    const set = listeners.current;
    set.add(setOpen);
    return () => {
      set.delete(setOpen);
    };
  }, [listeners]);

  const animStyle = useAnimatedStyle(() => {
    const p = dockProgress.get();
    return {
      opacity: interpolate(p, [0, 0.3], [1, 0], Extrapolation.CLAMP),
      transform: [{ translateY: interpolate(p, [0, 1], [0, 18], Extrapolation.CLAMP) }],
    };
  });

  const interactive = !open && !hidden;
  return (
    <Animated.View
      pointerEvents={interactive ? "auto" : "none"}
      accessibilityElementsHidden={!interactive}
      importantForAccessibility={interactive ? "auto" : "no-hide-descendants"}
      style={[s.bottomTabsOverlay, s.fade, { bottom, opacity: hidden ? 0 : 1 }]}
    >
      <Animated.View style={animStyle}>{tabs}</Animated.View>
    </Animated.View>
  );
}

/**
 * Isolates dock-open React state so opening the keyboard or photo tray only re-renders the composer, never the thread behind it.
 * Also lets a downward drag from the composer footer dismiss the keyboard or photo tray.
 */
function KeyboardOpenScope({
  listeners,
  onDismiss,
  dockProgress,
  composerExpand,
  children,
}: {
  listeners: React.RefObject<Set<(open: boolean) => void>>;
  onDismiss: () => void;
  dockProgress: SharedValue<number>;
  composerExpand: ComposerExpandContextValue;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(() => Keyboard.isVisible());
  useEffect(() => {
    const set = listeners.current;
    set.add(setOpen);
    return () => {
      set.delete(setOpen);
    };
  }, [listeners]);
  const dragDown = useMemo(
    () =>
      Gesture.Pan()
        .enabled(open)
        .activeOffsetY(14)
        .failOffsetY(-10)
        .failOffsetX([-18, 18])
        .onStart(() => {
          "worklet";
          scheduleOnRN(onDismiss);
        }),
    [open, onDismiss],
  );
  return (
    <KeyboardOpenContext value={open}>
      <DockProgressContext value={dockProgress}>
        <ComposerExpandContext value={composerExpand}>
          <GestureDetector gesture={dragDown}>{children}</GestureDetector>
        </ComposerExpandContext>
      </DockProgressContext>
    </KeyboardOpenContext>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  dockColumn: { position: "absolute", left: 0, right: 0, bottom: 0 },
  aboveComposer: { position: "relative", zIndex: 1, minHeight: JUMP_SIZE, marginBottom: JUMP_GAP, justifyContent: "flex-end", alignItems: "center" },
  bottomTabsOverlay: { position: "absolute", left: 0, right: 0, height: BOTTOM_TABS_HEIGHT },
  floatingLeft: { position: "absolute", right: 12, bottom: 0 },
  jump: { alignSelf: "center" },
  // A CSS transition (Reanimated): the button fades on the UI thread as it shows or hides, never per frame from React.
  fade: { transitionProperty: "opacity", transitionDuration: 180, transitionTimingFunction: "ease-out" } as object,
});

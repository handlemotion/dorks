import { ArrowDown } from "@/components/icons";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Keyboard, StyleSheet, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { KeyboardController, KeyboardStickyView, useKeyboardHandler } from "react-native-keyboard-controller";
import Animated, { Easing, Extrapolation, interpolate, useAnimatedStyle, useSharedValue, withTiming, type SharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { BOTTOM_TABS_HEIGHT } from "@/components/ChatBottomTabs";
import { useBarInset } from "@/components/FloatingBar";
import { BottomFade, PressableScale } from "@/components/HeaderChrome";
import { GlassSurface, LIQUID } from "@/components/Glass";
import { Icon } from "@/components/Icon";
import { useMessageMenu } from "@/lib/messageMenu";
import { closePhotoSheet, subscribePhotoSheetHeight } from "@/lib/photos";
import { useColors } from "@/lib/theme";

export type DrawerPanGesture = ReturnType<typeof Gesture.Pan>;

const KeyboardOpenContext = createContext(false);

/** Whether the software keyboard is currently open over the active ChatPage. */
export function useKeyboardOpen(): boolean {
  return useContext(KeyboardOpenContext);
}

/** The composer's clearance over the home indicator: the bottom inset less what the indicator itself leaves free. */
const INDICATOR_SLACK = 16;
/** The gap under the composer, over the indicator or the keyboard (+4px extra breathing room above keyboard). */
const GAP = 10;
/** The scroll-to-end button's gap over the composer. */
const JUMP_GAP = 10;

/** How far the thread's content must keep clear of the floating chrome: the bar at the top, the composer at the bottom. */
export type ChatInsets = { top: number; bottom: number };

/**
 * The keyboard as the thread needs it, once per change (not per frame): its height over the screen's bottom edge, how much higher
 * the composer rides with it (the keyboard less the room the composer keeps under it for the home indicator), and how long it moves.
 */
export type ChatKeyboard = { height: number; lift: number; duration: number };

/**
 * A chat, edge to edge: the thread fills the screen and scrolls under the floating bar and the floating composer. The thread softens
 * itself under both with iOS's soft scroll edge (apps/web/src/phone/edges.tsx), so nothing is painted here. The thread is never
 * resized. The composer rides the keyboard by a transform on the UI thread (KeyboardStickyView: the keyboard's own curve, frame by
 * frame, with no layout pass and no React state), and the thread is told the keyboard's height once
 * as it starts to move (`onKeyboard`), so it eases its own bottom room over the same duration. The thread is told the insets so its
 * first and last messages rest clear of the chrome. (iPhone only: the app does not support iPad, whose windowed keyboard heights
 * keyboard-controller 1.22.7 misreads, issue 1680.)
 *
 * `jump` is the thread's scroll-to-end button: a native glass circle floating over the composer, riding with it.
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
  /** Optional 4-tab bar rendered directly under the composer, hidden when the keyboard is open. */
  bottomTabs?: ReactNode;
  /** Renders a soft native blur+fade veil behind the composer and bottom tabs (used on non-chat tabs). */
  bottomFade?: boolean;
  /** Optional pill floating above the composer on the left (e.g. open PRs indicator), riding with the keyboard. */
  floatingLeft?: ReactNode;
  jump?: { shown: boolean; onPress: () => void };
  onKeyboard?: (keyboard: ChatKeyboard) => void;
  children: (insets: ChatInsets) => ReactNode;
}) {
  const c = useColors();
  const defaultTop = useBarInset();
  const top = topInset ?? defaultTop;
  // The one source of the bottom safe area: the composer keeps `rest` under it with the keyboard down and gives it back as it rises.
  const { bottom } = useSafeAreaInsets();
  const rest = Math.max(bottom - INDICATOR_SLACK, 0);
  const [height, setHeight] = useState(0);
  const [restHeight, setRestHeight] = useState(0);
  const keyboardOpenListeners = useRef(new Set<(open: boolean) => void>());
  const keyboardOpenRef = useRef(false);
  const keyboardProgress = useSharedValue(0);
  const trayLift = useSharedValue(0);
  const trayOpen = useRef(false);
  const handler = useRef(onKeyboard);
  useEffect(() => {
    handler.current = onKeyboard;
  });
  const post = useCallback((keyboard: ChatKeyboard) => {
    if (keyboard.height > 0 && trayOpen.current) closePhotoSheet();
    handler.current?.(keyboard);
    const open = keyboard.height > 0 || trayOpen.current;
    keyboardOpenRef.current = open;
    for (const notify of keyboardOpenListeners.current) notify(open);
  }, []);

  // Lift the composer and transcript smoothly above the keyboard-style photo tray when it opens.
  useEffect(() => {
    return subscribePhotoSheetHeight((trayHeight, duration) => {
      trayOpen.current = trayHeight > 0;
      keyboardOpenRef.current = trayHeight > 0;
      const lift = Math.max(0, trayHeight - rest);
      trayLift.set(withTiming(lift, { duration, easing: Easing.bezier(0.22, 1, 0.36, 1) }));
      keyboardProgress.set(withTiming(trayHeight > 0 ? 1 : 0, { duration: Math.min(200, duration || 200) }));
      handler.current?.({ height: trayHeight, lift, duration });
      for (const notify of keyboardOpenListeners.current) notify(trayHeight > 0);
    });
  }, [rest, trayLift, keyboardProgress]);

  const dismiss = useCallback(() => {
    Keyboard.dismiss();
    void KeyboardController.dismiss();
    if (trayOpen.current) closePhotoSheet();
  }, []);
  const trayLiftStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: -trayLift.get() }],
  }));

  // A message's focus menu covers the thread: the composer fades so the thread's blur reaches the screen's edge.
  const menu = useMessageMenu();
  useKeyboardHandler(
    {
      // At keyboardWillShow / WillHide (and a height change, such as the emoji keyboard): the destination height, once.
      onStart: (e) => {
        "worklet";
        keyboardProgress.set(withTiming(e.height > 0 ? 1 : 0, { duration: Math.min(180, e.duration || 180) }));
        scheduleOnRN(post, { height: e.height, lift: Math.max(0, e.height - rest), duration: e.duration });
      },
      // Track interactive keyboard drag frame-by-frame on the UI thread so tabs collapse in lockstep.
      onMove: (e) => {
        "worklet";
        keyboardProgress.set(e.progress);
      },
      // Reconcile on animation end (e.g. cancelled interactive dismiss rebounding open).
      onEnd: (e) => {
        "worklet";
        keyboardProgress.set(e.height > 0 ? 1 : 0);
        scheduleOnRN(post, { height: e.height, lift: Math.max(0, e.height - rest), duration: 0 });
      },
    },
    [rest, post, keyboardProgress],
  );
  // Keep the thread's resting bottom inset stable while the keyboard moves so the WebView glides purely via `--phone-lift` without layout snaps.
  const threadBottom = (restHeight || height) + (floatingLeft ? 46 : 0);
  const content = children({ top, bottom: threadBottom });
  return (
    <View style={[s.fill, { backgroundColor: background }]}>
      {gesture ? (
        <GestureDetector gesture={gesture}>
          <View style={s.fill}>{content}</View>
        </GestureDetector>
      ) : (
        content
      )}
      <KeyboardStickyView offset={{ closed: 0, opened: rest }} style={StyleSheet.absoluteFill} pointerEvents="box-none">
        <Animated.View style={[StyleSheet.absoluteFill, trayLiftStyle]} pointerEvents="box-none">
          {bottomFade && height > 0 && <BottomFade height={height + 36} />}
          {floatingLeft && (
            <Animated.View
              pointerEvents={!menu ? "box-none" : "none"}
              accessibilityElementsHidden={menu}
              importantForAccessibility={!menu ? "auto" : "no-hide-descendants"}
              style={[s.floatingLeft, s.fade, { bottom: height + JUMP_GAP, opacity: menu ? 0 : 1 }]}
            >
              {floatingLeft}
            </Animated.View>
          )}
          <JumpOverlay jump={jump} menu={menu} bottom={height + JUMP_GAP} color={c.text} />
          <KeyboardOpenScope listeners={keyboardOpenListeners} onDismiss={dismiss} bottomTabs={bottomTabs} keyboardProgress={keyboardProgress}>
            <Animated.View
              pointerEvents={menu ? "none" : "auto"}
              accessibilityElementsHidden={menu}
              importantForAccessibility={menu ? "no-hide-descendants" : "auto"}
              style={[s.composer, s.fade, { paddingBottom: rest + GAP, opacity: menu ? 0 : 1 }]}
              onLayout={(e) => {
                const next = Math.round(e.nativeEvent.layout.height);
                setHeight(next);
                if (!keyboardOpenRef.current) setRestHeight(next);
              }}
            >
              {composer}
              <BottomTabsSlot />
            </Animated.View>
          </KeyboardOpenScope>
        </Animated.View>
      </KeyboardStickyView>
      {bar}
    </View>
  );
}

const JUMP_SIZE = 36;

function JumpOverlay({ jump, menu, bottom, color }: { jump?: { shown: boolean; onPress: () => void }; menu: boolean; bottom: number; color: string }) {
  const c = useColors();
  if (!jump) return null;
  const visible = jump.shown && !menu;
  const circle = {
    width: JUMP_SIZE,
    height: JUMP_SIZE,
    borderRadius: JUMP_SIZE / 2,
    alignItems: "center" as const,
    justifyContent: "center" as const,
  };
  return (
    <Animated.View
      pointerEvents={visible ? "box-none" : "none"}
      accessibilityElementsHidden={!visible}
      importantForAccessibility={visible ? "auto" : "no-hide-descendants"}
      style={[s.jump, s.fade, { bottom, opacity: visible ? 1 : 0 }]}
    >
      <PressableScale accessibilityLabel="Scroll to latest" hitSlop={8} onPress={jump.onPress} style={circle}>
        {LIQUID ? (
          <GlassSurface interactive style={circle}>
            <Icon icon={ArrowDown} size={16} color={color} />
          </GlassSurface>
        ) : (
          <View style={[circle, { backgroundColor: c.headerButtonBg }]}>
            <Icon icon={ArrowDown} size={16} color={color} />
          </View>
        )}
      </PressableScale>
    </Animated.View>
  );
}

const BottomTabsContext = createContext<ReactNode>(null);
const KeyboardProgressContext = createContext<SharedValue<number> | null>(null);
const TABS_SLOT_HEIGHT = BOTTOM_TABS_HEIGHT + 6;

function BottomTabsSlot() {
  const open = useContext(KeyboardOpenContext);
  const tabs = useContext(BottomTabsContext);
  const progress = useContext(KeyboardProgressContext);
  const animStyle = useAnimatedStyle(() => {
    const p = progress ? progress.get() : 0;
    return {
      height: interpolate(p, [0, 1], [TABS_SLOT_HEIGHT, 0], Extrapolation.CLAMP),
      opacity: interpolate(p, [0, 0.3], [1, 0], Extrapolation.CLAMP),
    };
  });
  if (!tabs) return null;
  return (
    <Animated.View pointerEvents={open ? "none" : "auto"} accessibilityElementsHidden={open} style={[s.bottomTabsWrap, animStyle]}>
      {tabs}
    </Animated.View>
  );
}

/** Isolates keyboardOpen state so opening the keyboard only re-renders the composer, never the thread behind it. Also lets a downward drag from the composer footer dismiss the keyboard or photo tray. */
function KeyboardOpenScope({
  listeners,
  onDismiss,
  bottomTabs,
  keyboardProgress,
  children,
}: {
  listeners: React.RefObject<Set<(open: boolean) => void>>;
  onDismiss: () => void;
  bottomTabs?: ReactNode;
  keyboardProgress: SharedValue<number>;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(() => Keyboard.isVisible());
  useEffect(() => {
    const set = listeners.current;
    set.add(setOpen);
    const show = Keyboard.addListener("keyboardDidShow", () => {
      keyboardProgress.set(1);
      setOpen(true);
    });
    const hide = Keyboard.addListener("keyboardDidHide", () => {
      keyboardProgress.set(0);
      setOpen(false);
    });
    return () => {
      set.delete(setOpen);
      show.remove();
      hide.remove();
    };
  }, [listeners, keyboardProgress]);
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
      <KeyboardProgressContext value={keyboardProgress}>
        <BottomTabsContext value={bottomTabs}>
          <GestureDetector gesture={dragDown}>{children}</GestureDetector>
        </BottomTabsContext>
      </KeyboardProgressContext>
    </KeyboardOpenContext>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  composer: { position: "absolute", left: 0, right: 0, bottom: 0 },
  bottomTabsWrap: { paddingTop: 6, overflow: "hidden" },
  floatingLeft: { position: "absolute", right: 12 },
  jump: { position: "absolute", alignSelf: "center" },
  // A CSS transition (Reanimated): the button fades on the UI thread as it shows or hides, never per frame from React.
  fade: { transitionProperty: "opacity", transitionDuration: 180, transitionTimingFunction: "ease-out" } as object,
});

import { useState, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { KeyboardAvoidingView, useKeyboardState } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useBarInset } from "@/components/FloatingBar";
import { EdgeFade } from "@/components/Glass";

/** The composer's clearance over the home indicator: the bottom inset less what the indicator itself leaves free. */
const INDICATOR_SLACK = 16;
/** The gap under the composer, over the indicator or the keyboard. */
const GAP = 6;

/** How far the thread's content must keep clear of the floating chrome: the bar at the top, the composer at the bottom. */
export type ChatInsets = { top: number; bottom: number };

/**
 * A chat, edge to edge: the thread fills the screen and scrolls under the floating bar and the floating composer, which fade it out at
 * either edge. The keyboard pushes the composer and the thread's bottom up with it (the system keyboard's own motion, frame by frame,
 * through keyboard-controller). The thread is told the insets so its first and last messages rest clear of the chrome.
 */
export function ChatPage({ background, bar, composer, children }: { background: string; bar: ReactNode; composer: ReactNode; children: (insets: ChatInsets) => ReactNode }) {
  const top = useBarInset();
  const { bottom } = useSafeAreaInsets();
  const keyboard = useKeyboardState((state) => state.isVisible);
  const [height, setHeight] = useState(0);
  return (
    <View style={[s.fill, { backgroundColor: background }]}>
      <KeyboardAvoidingView behavior="padding" automaticOffset style={s.fill}>
        {children({ top, bottom: height })}
        <EdgeFade edge="bottom" height={height + 20} color={background} />
        <View style={[s.composer, { paddingBottom: keyboard ? GAP : Math.max(bottom - INDICATOR_SLACK, 0) + GAP }]} onLayout={(e) => setHeight(Math.round(e.nativeEvent.layout.height))}>
          {composer}
        </View>
      </KeyboardAvoidingView>
      {bar}
    </View>
  );
}

const s = StyleSheet.create({ fill: { flex: 1 }, composer: { position: "absolute", left: 0, right: 0, bottom: 0 } });

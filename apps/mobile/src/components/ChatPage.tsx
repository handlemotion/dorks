import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

/** The composer's clearance over the home indicator: the bottom inset less what the indicator itself leaves free. */
const INDICATOR_SLACK = 16;

/**
 * Reserve the space the system keyboard occupies as it moves so the transcript ends above the composer. Below the composer the
 * home indicator's inset is filled with the page's own colour (the bundled thread is whiter than the native page), and trimmed so the
 * composer sits just above the indicator.
 */
export function ChatPage({ children, background }: { children: ReactNode; background?: string }) {
  const { bottom } = useSafeAreaInsets();
  return (
    <View style={[s.fill, { backgroundColor: background, paddingBottom: Math.max(bottom - INDICATOR_SLACK, 0) }]}>
      <KeyboardAvoidingView behavior="padding" automaticOffset style={s.fill}>
        {children}
      </KeyboardAvoidingView>
    </View>
  );
}

const s = StyleSheet.create({ fill: { flex: 1 } });

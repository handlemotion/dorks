import type { ReactNode } from "react";
import { StyleSheet } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { SafeAreaView } from "react-native-safe-area-context";

/** Reserve the space the system keyboard occupies as it moves so the transcript ends above the composer. */
export function ChatPage({ children }: { children: ReactNode }) {
  return (
    <SafeAreaView edges={["bottom"]} style={s.fill}>
      <KeyboardAvoidingView behavior="padding" automaticOffset style={s.fill}>
        {children}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({ fill: { flex: 1 } });

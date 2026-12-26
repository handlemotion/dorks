import { router } from "expo-router";
import { ChevronLeft } from "@/components/icons";
import { useRef, useState, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, TextInput, View, type TextInputInstance } from "react-native";
import { KeyboardStickyView } from "react-native-keyboard-controller";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { ChatGradient } from "@/components/ChatGradient";
import { GlassCircle } from "@/components/Glass";
import { fonts, useColors } from "@/lib/theme";

/** A sign-in step pushed over the first page (swipe back or the chevron): a heading and a line at the top, the input, and the action pinned above the keyboard. */
export function SignInPage({ title, detail, children, footer }: { title: string; detail?: ReactNode; children: ReactNode; footer: ReactNode }) {
  const c = useColors();
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.root, { backgroundColor: c.island }]}>
      <ChatGradient />
      <SafeAreaView style={styles.screen} edges={["top", "bottom"]}>
        <View style={styles.body}>
          <View style={styles.back}>
            <GlassCircle symbol="chevron.left" icon={ChevronLeft} label="Back" onPress={() => router.back()} />
          </View>
          <View style={styles.head}>
            <Text accessibilityRole="header" maxFontSizeMultiplier={1.4} style={[styles.title, { color: c.text }]}>
              {title}
            </Text>
            {detail ? (
              <Text maxFontSizeMultiplier={1.4} style={[styles.detail, { color: c.muted }]}>
                {detail}
              </Text>
            ) : null}
          </View>
          <View style={styles.content}>{children}</View>
          {/* Rides on the keyboard frame by frame; the home-indicator inset it no longer needs becomes its lift, so it floats 16pt above. */}
          <KeyboardStickyView offset={{ closed: 0, opened: insets.bottom }} style={styles.footer}>
            {footer}
          </KeyboardStickyView>
        </View>
      </SafeAreaView>
    </View>
  );
}

/** Six boxes over one hidden field: typing, pasting and the keyboard's one-time-code autofill all fill it. */
export function CodeBoxes({ value, onChange, onSubmit, invalid }: { value: string; onChange: (digits: string) => void; onSubmit: () => void; invalid?: boolean }) {
  const c = useColors();
  const input = useRef<TextInputInstance>(null);
  const [focused, setFocused] = useState(true);
  return (
    <Pressable onPress={() => input.current?.focus()} style={styles.boxes} accessible={false}>
      {Array.from({ length: 6 }, (_, i) => {
        const current = focused && (i === value.length || (i === 5 && value.length === 6));
        return (
          <View key={i} style={[styles.box, { backgroundColor: c.surface, borderColor: invalid ? c.danger : current ? c.primary : c.border }]}>
            <Text maxFontSizeMultiplier={1.2} style={[styles.digit, { color: c.text }]}>
              {value[i] ?? ""}
            </Text>
          </View>
        );
      })}
      <TextInput
        ref={input}
        accessibilityLabel="6-digit code"
        value={value}
        onChangeText={(next) => onChange(next.replace(/\D/g, "").slice(0, 6))}
        onSubmitEditing={onSubmit}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        keyboardType="number-pad"
        autoComplete="one-time-code"
        textContentType="oneTimeCode"
        maxLength={6}
        autoFocus
        caretHidden
        style={styles.hidden}
      />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  screen: { flex: 1 },
  body: { flex: 1, paddingHorizontal: 24, paddingBottom: 16 },
  back: { height: 48, justifyContent: "center", alignSelf: "flex-start", marginLeft: -6 },
  head: { gap: 8, paddingTop: 12 },
  title: { fontFamily: fonts.medium, fontSize: 24, lineHeight: 30, letterSpacing: -0.4 },
  detail: { fontFamily: fonts.regular, fontSize: 16, lineHeight: 22 },
  content: { flex: 1, paddingTop: 28, gap: 16 },
  footer: { gap: 12 },
  boxes: { flexDirection: "row", gap: 8 },
  box: { flex: 1, height: 60, borderRadius: 14, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  digit: { fontFamily: fonts.medium, fontSize: 24, lineHeight: 30 },
  hidden: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, opacity: 0.011, color: "transparent" },
});

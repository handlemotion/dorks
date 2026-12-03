import type { Dork } from "@dorks/client";
import { useRouter } from "expo-router";
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import type { ReactNode } from "react";
import { Keyboard, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Icon } from "@/components/Icon";
import { type as size, useColors } from "@/lib/theme";

const BAR_HEIGHT = 48;
const CONTROL = 32;

/** A session's screen: the chat's title on the top rail. Its tabs (the chat, pull requests, progress, artifacts) are the thread's own bar, below. */
export function SessionTabs({ dork, children }: { dorkId: string; dork?: Dork | null; children: ReactNode }) {
  return <ChatTabs title={dork?.title}>{children}</ChatTabs>;
}

/** The top rail: a back button and the chat's title. A new chat has no title yet. */
export function ChatTabs({ children, title }: { children: ReactNode; title?: string }) {
  const c = useColors();
  const router = useRouter();
  const { top } = useSafeAreaInsets();
  return (
    <View style={[s.screen, { backgroundColor: c.background, paddingTop: top }]}>
      <View style={s.bar}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Back"
          onPress={() => {
            Keyboard.dismiss();
            if (router.canGoBack()) router.back();
            else router.replace("/");
          }}
          style={s.controlTarget}
        >
          {({ pressed }) => (
            <View style={[s.control, { borderColor: c.border }, pressed && s.pressed]}>
              <Icon icon={ChevronLeft} size={16} color={c.text} />
            </View>
          )}
        </Pressable>
        <Text accessibilityRole="header" numberOfLines={1} style={[s.title, { color: c.text }]}>
          {title || "New chat"}
        </Text>
      </View>
      <View style={s.screen}>{children}</View>
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1 },
  bar: { height: BAR_HEIGHT, flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 5 },
  controlTarget: { width: 38, height: 38, alignItems: "center", justifyContent: "center" },
  control: { width: CONTROL, height: CONTROL, borderWidth: StyleSheet.hairlineWidth, borderRadius: CONTROL / 2, alignItems: "center", justifyContent: "center" },
  pressed: { opacity: 0.7 },
  title: { flex: 1, fontSize: size.ui, fontWeight: "500" },
});

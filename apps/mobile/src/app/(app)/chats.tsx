import { useDorks, useOptionalDorksClient } from "@dorks/client/react";
import type { Dork } from "@dorks/client";
import { useRouter } from "expo-router";
import { SymbolView, type SFSymbol } from "expo-symbols";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useCurrentChat } from "@/lib/chat";
import { WorkspaceMenu } from "@/components/WorkspaceMenu";
import { radius, type as size, useColors } from "@/lib/theme";

function Row({ icon, label, onPress, selected, detail }: { icon?: SFSymbol; label: string; onPress: () => void; selected?: boolean; detail?: string }) {
  const c = useColors();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityState={{ selected }} style={({ pressed }) => [s.row, { backgroundColor: selected || pressed ? c.selected : "transparent" }]}>
      {icon && <SymbolView name={icon} size={17} tintColor={c.text} />}
      <Text numberOfLines={1} style={[s.label, { color: c.text }]}>
        {label}
      </Text>
      {detail && <Text style={[s.detail, { color: c.muted }]}>{detail}</Text>}
    </Pressable>
  );
}

function ChatsTitle() {
  const c = useColors();
  return useDorks()?.length ? <Text style={[s.section, { color: c.muted }]}>Chats</Text> : null;
}

function ChatList({ onOpen }: { onOpen: (id: string) => void }) {
  const dorks = useDorks();
  const { dorkId } = useCurrentChat();
  if (!dorks) return null;
  return dorks.map((d: Dork) => <Row key={d.id} label={d.title || "New chat"} detail={d.state === "working" ? "…" : undefined} selected={d.id === dorkId} onPress={() => onOpen(d.id)} />);
}

/** The workspace switcher, chat list and workspace pages. */
export default function ChatsPage() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { setDorkId } = useCurrentChat();
  const client = useOptionalDorksClient();
  const openChat = (id: string | null) => {
    setDorkId(id);
    router.dismissTo("/");
  };
  return (
    <ScrollView style={s.root} contentContainerStyle={[s.body, { paddingBottom: insets.bottom + 16 }]}>
      <View style={s.head}>
        <WorkspaceMenu />
      </View>
      <View style={s.group}>
        {client && <Row icon="square.and.pencil" label="New chat" onPress={() => openChat(null)} />}
        {client && <Row icon="square.grid.2x2" label="Plugins" onPress={() => router.push("/customize")} />}
        {client && <Row icon="clock" label="Automations" onPress={() => router.push("/automations")} />}
        <Row icon="gearshape" label="Settings" onPress={() => router.push("/settings")} />
      </View>
      {client && (
        <>
          <ChatsTitle />
          <View style={s.group}>
            <ChatList onOpen={openChat} />
          </View>
        </>
      )}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  root: { flex: 1 },
  body: { paddingHorizontal: 12, paddingTop: 8 },
  head: { paddingHorizontal: 8, paddingBottom: 16, gap: 2, alignItems: "flex-start" },
  group: { gap: 2 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, height: 44, paddingHorizontal: 10, borderRadius: radius.control },
  label: { flex: 1, fontSize: size.ui },
  detail: { fontSize: size.small },
  section: { fontSize: size.small, paddingHorizontal: 10, paddingTop: 20, paddingBottom: 6 },
});

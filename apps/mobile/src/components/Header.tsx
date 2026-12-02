import { useRouter } from "expo-router";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { GlassIconButton } from "@/components/Glass";
import { WorkspaceMenu } from "@/components/WorkspaceMenu";

/** The top bar on workspace pages outside a thread. */
export function Header() {
  const { top } = useSafeAreaInsets();
  const router = useRouter();
  return (
    <View style={[s.bar, { paddingTop: top + 4 }]}>
      <GlassIconButton icon="line.3.horizontal" label="Chats" onPress={() => router.navigate("/chats")} />
      <View style={s.center}>
        <WorkspaceMenu />
      </View>
      <View style={s.end} />
    </View>
  );
}

const s = StyleSheet.create({
  bar: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 20, paddingBottom: 8 },
  center: { flex: 1, minWidth: 0, alignItems: "center" },
  end: { width: 44 },
});

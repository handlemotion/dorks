import * as Application from "expo-application";
import { useRouter } from "expo-router";
import * as Updates from "expo-updates";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { authClient } from "@/lib/auth";
import { useWorkspace } from "@/lib/workspaces";
import { radius, type as size, useColors } from "@/lib/theme";

export default function SettingsScreen() {
  const c = useColors();
  const router = useRouter();
  const { name, error } = useWorkspace();
  const { data } = authClient.useSession();
  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" style={{ backgroundColor: c.background }} contentContainerStyle={s.body}>
      <View style={s.section}>
        <Text style={[s.sectionTitle, { color: c.muted }]}>Workspace</Text>
        <Text style={[s.title, { color: c.text }]}>{name ?? "Dorks Cloud"}</Text>
        <Pressable onPress={() => router.push("/invite")} style={[s.button, { backgroundColor: c.fill }]}>
          <Text style={[s.title, { color: c.text }]}>Invitations</Text>
        </Pressable>
      </View>
      {error && <Text style={[s.detail, { color: c.danger }]}>{error}</Text>}

      <View style={s.section}>
        <Text style={[s.sectionTitle, { color: c.muted }]}>Account</Text>
        {data?.user.email ? <Text style={[s.detail, { color: c.muted }]}>{data.user.email}</Text> : null}
        <Pressable onPress={() => void authClient.signOut()} style={[s.button, { backgroundColor: c.fill }]}>
          <Text style={[s.title, { color: c.danger }]}>Sign out</Text>
        </Pressable>
      </View>

      <Text style={[s.detail, { color: c.muted }]}>
        Dorks {Application.nativeApplicationVersion} ({Application.nativeBuildVersion}){Updates.channel ? ` · ${Updates.channel}` : ""}
        {Updates.updateId ? ` · update ${Updates.updateId.slice(0, 8)}` : ""}
      </Text>
    </ScrollView>
  );
}

const s = StyleSheet.create({
  body: { padding: 20, gap: 32 },
  section: { gap: 10 },
  sectionTitle: { fontSize: size.small },
  title: { fontSize: size.ui },
  detail: { fontSize: size.small, lineHeight: 18 },
  button: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, height: 44, borderRadius: radius.control },
});

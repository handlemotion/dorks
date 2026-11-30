import { useRouter } from "expo-router";
import { SymbolView } from "expo-symbols";
import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { Header } from "@/components/Header";
import { useWorkspace } from "@/lib/workspaces";
import { radius, type as size, useColors } from "@/lib/theme";

/** A workspace without an available runtime can still switch orgs or open account settings. */
export default function Welcome() {
  const c = useColors();
  const router = useRouter();
  const { error, org, refresh } = useWorkspace();
  const migrated = org?.plan === "teams" && org.runtime === "mac";
  const detail = error ?? (migrated ? "Move this workspace to the cloud in Dorks on your Mac." : "Choose a cloud workspace or set one up.");
  return (
    <View style={[s.fill, { backgroundColor: c.background }]}>
      <Header />
      <View style={s.center}>
        <SymbolView name="cloud" size={44} tintColor={c.muted} />
        <Text style={[s.title, { color: c.text }]}>{error ? "Couldn’t load workspaces" : "Cloud workspace unavailable"}</Text>
        <Text style={[s.detail, { color: c.muted }]}>{detail}</Text>
        <Pressable
          onPress={() => (error || migrated ? void refresh() : void Linking.openURL("https://dorks.build/login?next=/onboarding").catch(() => {}))}
          style={[s.button, { borderColor: c.hairline }]}
        >
          <Text style={[s.buttonText, { color: c.text }]}>{error || migrated ? "Try again" : "Set up Dorks Cloud"}</Text>
        </Pressable>
        {!error && (
          <Pressable onPress={() => router.push("/invite")} style={[s.button, { borderColor: c.hairline }]}>
            <Text style={[s.buttonText, { color: c.text }]}>View invitations</Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 10, paddingHorizontal: 40 },
  title: { fontSize: 20, fontWeight: "500", marginTop: 8, textAlign: "center" },
  button: { marginTop: 10, height: 36, paddingHorizontal: 14, borderRadius: radius.control, borderWidth: 1, justifyContent: "center" },
  detail: { fontSize: size.ui, textAlign: "center" },
  buttonText: { fontSize: size.small, fontWeight: "500" },
});

import { useRouter } from "expo-router";
import Cloud from "lucide-react-native/icons/cloud";
import Settings from "lucide-react-native/icons/settings";
import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { GlassIconButton } from "@/components/Glass";
import { Icon } from "@/components/Icon";
import { OrgSwitcher } from "@/components/OrgSwitcher";
import { useWorkspace } from "@/lib/workspaces";
import { radius, type as size, useColors } from "@/lib/theme";

/** A workspace without an available runtime can still switch orgs or open account settings. */
export default function Welcome() {
  const c = useColors();
  const router = useRouter();
  const { top } = useSafeAreaInsets();
  const { error, refresh } = useWorkspace();
  const detail = error ?? "Choose a hosted workspace or set one up.";
  return (
    <View style={[s.fill, { backgroundColor: c.background }]}>
      <View style={[s.top, { paddingTop: top + 2 }]}>
        <OrgSwitcher />
        <GlassIconButton icon={Settings} label="Settings" size={40} onPress={() => router.push("/settings")} />
      </View>
      <View style={s.center}>
        <Icon icon={Cloud} size={44} color={c.muted} />
        <Text style={[s.title, { color: c.text }]}>{error ? "Couldn’t load workspaces" : "Cloud workspace unavailable"}</Text>
        <Text style={[s.detail, { color: c.muted }]}>{detail}</Text>
        <Pressable onPress={() => (error ? void refresh() : void Linking.openURL("https://dorks.build/login?next=/onboarding").catch(() => {}))} style={[s.button, { borderColor: c.hairline }]}>
          <Text style={[s.buttonText, { color: c.text }]}>{error ? "Try again" : "Set up Dorks Cloud"}</Text>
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
  top: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, paddingLeft: 18, paddingRight: 16 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 10, paddingHorizontal: 40 },
  title: { fontSize: 20, fontWeight: "500", marginTop: 8, textAlign: "center" },
  button: { marginTop: 10, height: 36, paddingHorizontal: 14, borderRadius: radius.control, borderWidth: 1, justifyContent: "center" },
  detail: { fontSize: size.ui, textAlign: "center" },
  buttonText: { fontSize: size.small, fontWeight: "500" },
});

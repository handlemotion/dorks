import { useRouter } from "expo-router";
import Cloud from "lucide-react-native/icons/cloud";
import Settings from "lucide-react-native/icons/settings";
import { useCallback, useState } from "react";
import { Linking, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AccountDrawer } from "@/components/AccountDrawer";
import { Button } from "@/components/Button";
import { GlassCircle } from "@/components/Glass";
import { Icon } from "@/components/Icon";
import { OrgSwitcher } from "@/components/OrgSwitcher";
import { useWorkspace } from "@/lib/workspaces";
import { type as size, useColors } from "@/lib/theme";

/** A workspace without an available runtime can still switch orgs or open account settings. */
export default function Welcome() {
  const c = useColors();
  const router = useRouter();
  const { top } = useSafeAreaInsets();
  const { error, refresh } = useWorkspace();
  const [account, setAccount] = useState(false);
  const closeAccount = useCallback(() => setAccount(false), []);
  return (
    <View style={[s.fill, { backgroundColor: c.background }]}>
      <View style={[s.top, { paddingTop: top + 2 }]}>
        <OrgSwitcher onPress={() => setAccount(true)} />
        <GlassCircle symbol="gearshape" icon={Settings} label="Settings" onPress={() => router.push("/settings")} />
      </View>
      <View style={s.center}>
        <Icon icon={Cloud} size={44} color={c.muted} />
        <Text style={[s.title, { color: c.text }]}>{error ? "Couldn’t load workspaces" : "Cloud workspace unavailable"}</Text>
        {error ? <Text style={[s.detail, { color: c.muted }]}>{error}</Text> : null}
        <View style={s.actions}>
          <Button
            intent="outline"
            size="sm"
            label={error ? "Try again" : "Set up Dorks Cloud"}
            onPress={() => (error ? void refresh() : void Linking.openURL("https://dorks.build/login?next=/onboarding").catch(() => {}))}
          />
          {!error && <Button intent="outline" size="sm" label="View invitations" onPress={() => router.push("/invite")} />}
        </View>
      </View>
      <AccountDrawer open={account} onClose={closeAccount} />
    </View>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  top: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, paddingLeft: 18, paddingRight: 16 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 10, paddingHorizontal: 40 },
  title: { fontSize: 20, fontWeight: "500", marginTop: 8, textAlign: "center" },
  actions: { marginTop: 10, gap: 10, alignSelf: "stretch" },
  detail: { fontSize: size.ui, textAlign: "center" },
});

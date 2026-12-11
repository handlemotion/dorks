import { Button, Form, Host, Section, Text as SwiftText } from "@expo/ui/swift-ui";
import * as Application from "expo-application";
import { useRouter } from "expo-router";
import * as Updates from "expo-updates";
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { authClient } from "@/lib/auth";
import { signOut as signOutEverywhere } from "@/lib/push";
import { useWorkspace } from "@/lib/workspaces";
import { radius, type as size, useColors } from "@/lib/theme";

/** Settings: on iOS SwiftUI's own grouped form (the workspace and Invitations, the account and Sign out, the build under it). */
export default function SettingsScreen() {
  const router = useRouter();
  const { name, error, token } = useWorkspace();
  const { data } = authClient.useSession();
  const version = `Dorks ${Application.nativeApplicationVersion} (${Application.nativeBuildVersion})${Updates.channel ? ` · ${Updates.channel}` : ""}${
    Updates.updateId ? ` · update ${Updates.updateId.slice(0, 8)}` : ""
  }`;
  const invitations = () => router.push("/invite");
  const signOut = () => void signOutEverywhere(token);
  if (Platform.OS !== "ios") return <Fallback name={name} error={error} email={data?.user.email} version={version} onInvitations={invitations} onSignOut={signOut} />;
  return (
    <Host style={s.fill}>
      <Form>
        <Section title={name ?? "Dorks Cloud"} footer={error ? <SwiftText>{error}</SwiftText> : undefined}>
          <Button label="Invitations" systemImage="envelope" onPress={invitations} />
        </Section>
        <Section title={data?.user.email} footer={<SwiftText>{version}</SwiftText>}>
          <Button label="Sign out" role="destructive" onPress={signOut} />
        </Section>
      </Form>
    </Host>
  );
}

/** Elsewhere (the web preview): the same rows as plain buttons. */
function Fallback({ name, error, email, version, onInvitations, onSignOut }: { name?: string; error?: string; email?: string; version: string; onInvitations: () => void; onSignOut: () => void }) {
  const c = useColors();
  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" style={{ backgroundColor: c.background }} contentContainerStyle={s.body}>
      <View style={s.section}>
        <Text style={[s.title, { color: c.text }]}>{name ?? "Dorks Cloud"}</Text>
        <Pressable onPress={onInvitations} style={[s.button, { backgroundColor: c.fill }]}>
          <Text style={[s.title, { color: c.text }]}>Invitations</Text>
        </Pressable>
      </View>
      {error && <Text style={[s.detail, { color: c.danger }]}>{error}</Text>}
      <View style={s.section}>
        {email ? <Text style={[s.detail, { color: c.muted }]}>{email}</Text> : null}
        <Pressable onPress={onSignOut} style={[s.button, { backgroundColor: c.fill }]}>
          <Text style={[s.title, { color: c.danger }]}>Sign out</Text>
        </Pressable>
      </View>
      <Text style={[s.detail, { color: c.muted }]}>{version}</Text>
    </ScrollView>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  body: { padding: 20, gap: 32 },
  section: { gap: 10 },
  title: { fontSize: size.ui },
  detail: { fontSize: size.small, lineHeight: 18 },
  button: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, height: 44, borderRadius: radius.control },
});

import { Button, Form, Host, Section, Text as SwiftText, Toggle } from "@expo/ui/swift-ui";
import * as Application from "expo-application";
import { useRouter } from "expo-router";
import * as Updates from "expo-updates";
import { useState } from "react";
import { Linking, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, View } from "react-native";
import { authClient } from "@/lib/auth";
import { useShareLocation } from "@/lib/location";
import { useWorkspace } from "@/lib/workspaces";
import { radius, type as size, useColors } from "@/lib/theme";

const LOCATION_NOTE = "Sends your approximate location (about a kilometre) with each message, so your dorks can answer questions about what is near you.";
const LOCATION_BLOCKED = "Location is off for Dorks. Turn it on in iOS Settings, then try again.";

/** Settings: on iOS SwiftUI's own grouped form (the workspace and Invitations, Share Location, the account and Sign out, the build under it). */
export default function SettingsScreen() {
  const router = useRouter();
  const { name, error } = useWorkspace();
  const { data } = authClient.useSession();
  const location = useLocationSetting();
  const version = `Dorks ${Application.nativeApplicationVersion} (${Application.nativeBuildVersion})${Updates.channel ? ` · ${Updates.channel}` : ""}${
    Updates.updateId ? ` · update ${Updates.updateId.slice(0, 8)}` : ""
  }`;
  const invitations = () => router.push("/invite");
  const signOut = () => void authClient.signOut();
  if (Platform.OS !== "ios") return <Fallback name={name} error={error} email={data?.user.email} version={version} location={location} onInvitations={invitations} onSignOut={signOut} />;
  return (
    <Host style={s.fill}>
      <Form>
        <Section title={name ?? "Dorks Cloud"} footer={error ? <SwiftText>{error}</SwiftText> : undefined}>
          <Button label="Invitations" systemImage="envelope" onPress={invitations} />
        </Section>
        <Section footer={<SwiftText>{location.blocked ? LOCATION_BLOCKED : LOCATION_NOTE}</SwiftText>}>
          <Toggle label="Share Location" systemImage="location" isOn={location.on} onIsOnChange={location.change} />
          {location.blocked ? <Button label="Open iOS Settings" onPress={() => void Linking.openSettings()} /> : null}
        </Section>
        <Section title={data?.user.email} footer={<SwiftText>{version}</SwiftText>}>
          <Button label="Sign out" role="destructive" onPress={signOut} />
        </Section>
      </Form>
    </Host>
  );
}

/** Share Location's switch; `blocked` once iOS will not ask again (the owner said no there), until it is turned on again. */
function useLocationSetting() {
  const [on, set] = useShareLocation();
  const [blocked, setBlocked] = useState(false);
  const change = (next: boolean) => void set(next).then((r) => setBlocked(!r.ok && r.settings));
  return { on, blocked, change };
}

/** Elsewhere (the web preview): the same rows as plain buttons. */
function Fallback({
  name,
  error,
  email,
  version,
  location,
  onInvitations,
  onSignOut,
}: {
  name?: string;
  error?: string;
  email?: string;
  version: string;
  location: ReturnType<typeof useLocationSetting>;
  onInvitations: () => void;
  onSignOut: () => void;
}) {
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
        <View style={s.row}>
          <Text style={[s.title, { color: c.text }]}>Share Location</Text>
          <Switch value={location.on} onValueChange={location.change} />
        </View>
        <Text style={[s.detail, { color: c.muted }]}>{location.blocked ? LOCATION_BLOCKED : LOCATION_NOTE}</Text>
      </View>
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
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  title: { fontSize: size.ui },
  detail: { fontSize: size.small, lineHeight: 18 },
  button: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, height: 44, borderRadius: radius.control },
});

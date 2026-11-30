import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";
import { Button } from "@/components/Button";
import { cloud } from "@/lib/cloud";
import { useAction } from "@/lib/signIn";
import { radius, useColors } from "@/lib/theme";
import { useWorkspace } from "@/lib/workspaces";

export default function AcceptInvitation() {
  const { code, name } = useLocalSearchParams<{ code: string; name?: string }>();
  const { token, refresh, select } = useWorkspace();
  const [entered, setEntered] = useState(code === "code" ? "" : code);
  const router = useRouter();
  const c = useColors();
  const accept = useAction(async () => {
    const { membership } = await cloud.accept(token, entered.trim());
    await refresh();
    router.dismissAll();
    select(membership.organizationId);
  });

  return (
    <View style={[s.body, { backgroundColor: c.background }]}>
      <Text style={[s.title, { color: c.text }]}>{name ? `Join ${name}` : "Join a workspace"}</Text>
      {!name && (
        <TextInput
          value={entered}
          onChangeText={setEntered}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="Invitation code"
          accessibilityLabel="Invitation code"
          placeholderTextColor={c.muted}
          style={[s.input, { color: c.text, backgroundColor: c.fill }]}
        />
      )}
      <Button label="Accept invitation" style={s.button} isPending={accept.isPending} disabled={!entered.trim()} onPress={() => accept.run()} />
      {!!accept.error && (
        <Text accessibilityRole="alert" style={{ color: c.danger }}>
          {accept.error.message}
        </Text>
      )}
    </View>
  );
}
const s = StyleSheet.create({
  body: { flex: 1, padding: 20, gap: 14 },
  title: { fontSize: 20, fontWeight: "500" },
  input: { minHeight: 44, borderRadius: radius.control, paddingHorizontal: 12 },
  button: { borderRadius: radius.control },
});

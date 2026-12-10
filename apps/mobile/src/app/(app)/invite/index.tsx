import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useState } from "react";
import { ActivityIndicator, ScrollView, StyleSheet, Text } from "react-native";
import { Button } from "@/components/Button";
import { cloud } from "@/lib/cloud";
import { errorText } from "@/lib/format";
import { radius, useColors } from "@/lib/theme";
import { useWorkspace } from "@/lib/workspaces";

export default function Invitations() {
  const { token } = useWorkspace();
  const c = useColors();
  const router = useRouter();
  const [items, setItems] = useState<Awaited<ReturnType<typeof cloud.invitations>>>();
  const [error, setError] = useState<string>();

  useFocusEffect(
    useCallback(() => {
      let current = true;
      void cloud.invitations(token).then(
        (result) => {
          if (!current) return;
          setItems(result.filter((item) => item.status === "pending" && new Date(item.expiresAt).getTime() > Date.now()));
          setError(undefined);
        },
        (e) => current && setError(errorText(e)),
      );
      return () => {
        current = false;
      };
    }, [token]),
  );

  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" style={{ backgroundColor: c.background }} contentContainerStyle={s.body}>
      {error && <Text style={{ color: c.danger }}>{error}</Text>}
      {!items && !error && <ActivityIndicator />}
      {items?.length === 0 && <Text style={{ color: c.muted }}>No pending invitations</Text>}
      {items?.map((item) => (
        <Button
          key={item.id}
          intent="outline"
          label={item.organizationName}
          style={s.button}
          onPress={() => router.push({ pathname: "/invite/[code]", params: { code: item.id, name: item.organizationName } })}
        />
      ))}
      <Button intent="outline" label="Enter invitation code" style={s.button} onPress={() => router.push("/invite/code")} />
    </ScrollView>
  );
}
const s = StyleSheet.create({ body: { padding: 20, gap: 12 }, button: { borderRadius: radius.control } });

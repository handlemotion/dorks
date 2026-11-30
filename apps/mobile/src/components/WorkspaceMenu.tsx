import { Button, Host, Menu, Picker, Text as UIText } from "@expo/ui/swift-ui";
import { tag } from "@expo/ui/swift-ui/modifiers";
import { useRouter } from "expo-router";
import { SymbolView } from "expo-symbols";
import { StyleSheet, Text, View } from "react-native";
import { useColors, type as size } from "@/lib/theme";
import { workspaceName } from "@/lib/workspace";
import { useWorkspace } from "@/lib/workspaces";

export function WorkspaceMenu() {
  const { name, org, orgs, user, select } = useWorkspace();
  const router = useRouter();
  const c = useColors();
  return (
    <Host matchContents style={s.host}>
      <Menu
        label={
          <View style={s.label} accessibilityLabel={name ? `Switch workspace, ${name}` : "Workspaces"}>
            <SymbolView name="square.grid.2x2" size={14} tintColor={c.muted} />
            <Text numberOfLines={1} style={[s.name, { color: c.text }]}>
              {name ?? "Workspaces"}
            </Text>
            <SymbolView name="chevron.down" size={10} tintColor={c.muted} />
          </View>
        }
      >
        {!!orgs?.length && (
          <Picker selection={org?.id ?? ""} onSelectionChange={(id: string) => select(id)}>
            {orgs.map((o) => (
              <UIText key={o.id} modifiers={[tag(o.id)]}>
                {workspaceName(o, user)}
              </UIText>
            ))}
          </Picker>
        )}
        <Button label="Invitations" systemImage="envelope" onPress={() => router.push("/invite")} />
        <Button label="Settings" systemImage="gearshape" onPress={() => router.push("/settings")} />
      </Menu>
    </Host>
  );
}

const s = StyleSheet.create({
  host: { maxWidth: "100%", minWidth: 0 },
  label: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, minHeight: 44 },
  name: { flexShrink: 1, fontSize: size.ui, fontWeight: "500" },
});

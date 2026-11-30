import { Button, Host, HStack, Image, Menu, Picker, Text } from "@expo/ui/swift-ui";
import { accessibilityLabel, font, foregroundStyle, frame, lineLimit, tag } from "@expo/ui/swift-ui/modifiers";
import { useRouter } from "expo-router";
import { useWindowDimensions } from "react-native";
import { useColors, type as size } from "@/lib/theme";
import { workspaceName } from "@/lib/workspace";
import { useWorkspace } from "@/lib/workspaces";

export function WorkspaceMenu() {
  const { name, org, orgs, user, select } = useWorkspace();
  const router = useRouter();
  const c = useColors();
  const { width } = useWindowDimensions();
  return (
    <Host matchContents>
      <Menu
        modifiers={[accessibilityLabel(name ? `Switch workspace, ${name}` : "Workspaces")]}
        label={
          <HStack spacing={6} modifiers={[frame({ minHeight: 44, maxWidth: Math.max(120, width - 154) })]}>
            <Image systemName="square.grid.2x2" size={14} color={c.muted} />
            <Text modifiers={[font({ size: size.ui, weight: "medium" }), foregroundStyle(c.text), lineLimit(1)]}>{name ?? "Workspaces"}</Text>
            <Image systemName="chevron.down" size={10} color={c.muted} />
          </HStack>
        }
      >
        {!!orgs?.length && (
          <Picker selection={org?.id ?? ""} onSelectionChange={(id: string) => select(id)}>
            {orgs.map((o) => (
              <Text key={o.id} modifiers={[tag(o.id)]}>
                {workspaceName(o, user)}
              </Text>
            ))}
          </Picker>
        )}
        <Button label="Invitations" systemImage="envelope" onPress={() => router.push("/invite")} />
        <Button label="Settings" systemImage="gearshape" onPress={() => router.push("/settings")} />
      </Menu>
    </Host>
  );
}

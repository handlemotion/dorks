import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { GlassIconButton } from "@/components/Glass";
import { WorkspaceMenu } from "@/components/WorkspaceMenu";
import { useShell } from "@/components/Shell";
import { type as size, useColors } from "@/lib/theme";

/** The top bar: the glass menu button (it slides the app open), an optional title, and an optional glass action on the right. */
export function Header({ title, right }: { title?: string; right?: ReactNode }) {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const shell = useShell();
  return (
    <View style={[s.bar, { paddingTop: insets.top + 4 }]}>
      <GlassIconButton icon="line.3.horizontal" label="Menu" onPress={shell.open} />
      <View style={s.center}>
        <WorkspaceMenu />
        {!!title && (
          <Text numberOfLines={1} style={[s.title, { color: c.muted }]}>
            {title}
          </Text>
        )}
      </View>
      <View style={s.right}>{right}</View>
    </View>
  );
}

const s = StyleSheet.create({
  bar: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 20, paddingBottom: 8 },
  center: { flex: 1, minWidth: 0, alignItems: "center" },
  title: { fontSize: size.small, marginTop: -6, paddingBottom: 4, maxWidth: "100%" },
  right: { width: 44, alignItems: "flex-end" },
});

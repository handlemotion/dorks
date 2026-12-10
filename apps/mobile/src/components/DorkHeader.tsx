import type { Dork } from "@dorks/client";
import { StyleSheet, Text, View } from "react-native";
import { DorkFace } from "@/components/DorkFace";
import { dorkIconState } from "@/components/DorkIcon";
import { faceSeedOf } from "@/lib/screenKind";
import { type as size, useColors } from "@/lib/theme";

/** A dork's thread's title, as the desktop's DorkHeader and Messages show a contact: its face beside its name. */
export function DorkHeader({ dork, title }: { dork: Dork; title: string }) {
  const c = useColors();
  return (
    <View style={s.who}>
      <DorkFace seed={faceSeedOf(dork)} state={dorkIconState(dork.state)} size={26} label="" />
      <Text numberOfLines={1} style={[s.name, { color: c.text }]}>
        {title}
      </Text>
    </View>
  );
}

const s = StyleSheet.create({ who: { flexDirection: "row", alignItems: "center", gap: 8, maxWidth: 240 }, name: { flexShrink: 1, fontSize: size.ui + 1, fontWeight: "500" } });

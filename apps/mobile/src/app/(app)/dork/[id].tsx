import { useDork, useDorks, useDorksClient } from "@dorks/client/react";
import * as Haptics from "expo-haptics";
import { useLocalSearchParams, useRouter } from "expo-router";
import CircleCheck from "lucide-react-native/icons/circle-check";
import Pin from "lucide-react-native/icons/pin";
import { useMemo } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DorkFace } from "@/components/DorkFace";
import { dorkFaceState } from "@/lib/dorkState";
import { Glyph } from "@/components/Glass";
import { WorkerRow } from "@/components/WorkerRow";
import { faceSeedOf, primaryDorkOf } from "@/lib/screenKind";
import { type as size, useColors } from "@/lib/theme";

/**
 * A dork's Details, as a native sheet over its thread (the contact card Messages opens from a name): its face and name (no status under
 * them), then the workers it started, if any (each opens its own thread, with its tabs), then Mark done. No headings: the rows say what they are.
 */
export default function DorkDetails() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const dork = useDork(id);
  const dorks = useDorks();
  const { actions } = useDorksClient();
  const router = useRouter();
  const c = useColors();
  const { bottom } = useSafeAreaInsets();
  const workers = useMemo(() => (dorks ?? []).filter((d) => d.parentId === id && !d.archived).sort((a, b) => b.lastActivityAt - a.lastActivityAt), [dorks, id]);
  const primary = primaryDorkOf(dorks)?.id === id;
  if (!dork) return <View style={[s.fill, { backgroundColor: c.background }]} />;
  const state = dorkFaceState(dork.state, { attention: dork.needsAttention });
  const name = dork.title || "New dork";
  const open = (worker: string) => {
    router.dismiss();
    router.push({ pathname: "/chat/[id]", params: { id: worker } });
  };
  return (
    <ScrollView style={[s.fill, { backgroundColor: c.background }]} contentContainerStyle={[s.body, { paddingBottom: bottom + 24 }]}>
      <View style={s.who}>
        <DorkFace asleep seed={faceSeedOf(dork)} state={state} size={88} label="" />
        <Text accessibilityRole="header" numberOfLines={2} style={[s.name, { color: c.text }]}>
          {name}
        </Text>
        {primary && (
          <View style={[s.chip, { backgroundColor: c.fill }]}>
            <Glyph symbol="pin.fill" icon={Pin} size={10} color={c.muted} />
            <Text style={[s.chipText, { color: c.muted }]}>Primary</Text>
          </View>
        )}
      </View>

      {workers.length > 0 && (
        <View style={[s.group, { backgroundColor: c.card }]}>
          {workers.map((w, n) => (
            <View key={w.id}>
              {n > 0 && <View style={[s.rule, { backgroundColor: c.hairline }]} />}
              <WorkerRow worker={w} onPress={() => open(w.id)} />
            </View>
          ))}
        </View>
      )}

      <View style={[s.group, { backgroundColor: c.card }]}>
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
            void actions.archiveDork(id, true);
            router.dismissTo("/");
          }}
          style={({ pressed }) => [s.action, pressed && { backgroundColor: c.selected }]}
        >
          <Glyph symbol="checkmark.circle" icon={CircleCheck} size={18} color={c.danger} />
          <Text style={[s.actionText, { color: c.danger }]}>Mark done</Text>
        </Pressable>
      </View>
    </ScrollView>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  body: { paddingHorizontal: 16, paddingTop: 28, gap: 8 },
  who: { alignItems: "center", gap: 10, paddingBottom: 18 },
  name: { fontSize: 20, lineHeight: 26, fontWeight: "500", textAlign: "center" },
  chip: { flexDirection: "row", alignItems: "center", gap: 4, height: 22, paddingHorizontal: 8, borderRadius: 11 },
  chipText: { fontSize: 12, fontWeight: "500" },
  group: { borderRadius: 16, overflow: "hidden", marginBottom: 16 },
  rule: { height: StyleSheet.hairlineWidth, marginLeft: 50 },
  action: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 50, paddingHorizontal: 16 },
  actionText: { fontSize: size.ui },
});

import * as Haptics from "expo-haptics";
import { useEffect, useMemo, useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import Animated, { ReduceMotion, useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { GlassSurface, LIQUID } from "@/components/Glass";
import { HEADER_BUTTON, PressableScale } from "@/components/HeaderChrome";
import { Icon } from "@/components/Icon";
import { Check, ChevronRight, X } from "@/components/icons";
import { useColors } from "@/lib/theme";
import type { ThreadModel } from "@/lib/threadProtocol";

type EffortOption = { label: string; model: string; effort?: string };
type ModelFamily = {
  id: string;
  name: string;
  model: string;
  efforts: EffortOption[];
};

const PAREN_EFFORT = /\s*\(([^)]+)\)\s*$/;

/** Strips redundant provider prefixes when a named family follows ("Gemini Neon" -> "Neon", "Claude Opus 4.6" -> "Opus 4.6"). */
export function shortModelName(name: string): string {
  const stripped = name.replace(/^(?:Gemini|Claude)\s+(?=[A-Za-z])/i, "").trim();
  return stripped || name;
}

export function formatEffort(effort?: string): string | undefined {
  if (!effort) return undefined;
  return effort.charAt(0).toUpperCase() + effort.slice(1);
}

/** Splits a trailing parenthesized thinking level ("Gemini Neon (High)") into short label + dimmed detail. */
export function splitModelLabel(raw: string, explicitEffort?: string): { label: string; detail?: string } {
  const match = PAREN_EFFORT.exec(raw);
  const base = match ? raw.slice(0, match.index).trim() : raw;
  const label = shortModelName(base);
  const detail = formatEffort(explicitEffort) ?? (match ? match[1]?.trim() : undefined);
  return { label, detail };
}

/** Groups choices into clean model families with optional effort tiers (handles both explicit `efforts` and parenthesized variants). */
function groupFamilies(model: ThreadModel): ModelFamily[] {
  const map = new Map<string, ModelFamily>();
  for (const c of model.choices) {
    const match = PAREN_EFFORT.exec(c.name);
    const baseName = shortModelName(match ? c.name.slice(0, match.index).trim() : c.name);
    const parenEffort = match?.[1]?.trim();
    const key = baseName.toLowerCase();
    let fam = map.get(key);
    if (!fam) {
      fam = { id: key, name: baseName, model: c.model, efforts: [] };
      map.set(key, fam);
    }
    if (c.efforts?.length) {
      for (const e of c.efforts) {
        const label = formatEffort(e) ?? e;
        if (!fam.efforts.some((x) => x.label.toLowerCase() === label.toLowerCase())) {
          fam.efforts.push({ label, model: c.model, effort: e });
        }
      }
    } else if (parenEffort) {
      if (!fam.efforts.some((x) => x.label.toLowerCase() === parenEffort.toLowerCase())) {
        fam.efforts.push({ label: parenEffort, model: c.model });
      }
    }
  }
  return [...map.values()];
}

function resolveActive(model: ThreadModel | undefined, families: ModelFamily[]) {
  const activeId = model?.model ?? model?.active?.model;
  const activeChoice = model?.choices.find((x) => x.model === activeId) ?? model?.choices[0];
  const { label, detail } = splitModelLabel(activeChoice?.name ?? activeId ?? "", model?.effort ?? model?.active?.effort);
  const currentFamily = families.find((f) => f.name.toLowerCase() === label.toLowerCase()) ?? families[0];
  return { currentFamily, activeEffortLabel: detail };
}

export type ProviderSwitch = {
  list: { id: string; label: string }[];
  active: string;
  onPick: (id: string) => void;
};

/** Proper rounded iOS bottom sheet for selecting provider (optional), model, and effort. */
export function ModelSheet({
  visible,
  model,
  providers,
  onPick,
  onClose,
}: {
  visible: boolean;
  model?: ThreadModel;
  providers?: ProviderSwitch;
  onPick: (model: string, effort?: string) => void;
  onClose: () => void;
}) {
  const c = useColors();
  const { bottom } = useSafeAreaInsets();
  const [effortExpanded, setEffortExpanded] = useState(false);
  const sheetY = useSharedValue(420);
  const backdropOpacity = useSharedValue(0);

  useEffect(() => {
    if (visible) {
      sheetY.set(420);
      backdropOpacity.set(0);
      backdropOpacity.set(withTiming(1, { duration: 180 }));
      sheetY.set(withSpring(0, { duration: 280, dampingRatio: 0.96, reduceMotion: ReduceMotion.System }));
    }
  }, [visible, sheetY, backdropOpacity]);

  const backdropStyle = useAnimatedStyle(() => ({ opacity: backdropOpacity.get() }));
  const sheetStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: sheetY.get() }],
  }));

  const families = useMemo(() => (model ? groupFamilies(model) : []), [model]);
  const { currentFamily, activeEffortLabel } = resolveActive(model, families);

  if (!model && !providers) return null;

  const selectFamily = (fam: ModelFamily) => {
    void Haptics.selectionAsync();
    const matchedEffort = fam.efforts.find((e) => e.label.toLowerCase() === (activeEffortLabel ?? "").toLowerCase()) ?? fam.efforts[0];
    const nextModel = matchedEffort ? matchedEffort.model : fam.model;
    const nextEffort = matchedEffort?.effort;
    onPick(nextModel === "default" ? "" : nextModel, nextEffort);
    if (!fam.efforts.length) onClose();
  };

  const selectEffort = (opt: EffortOption) => {
    void Haptics.selectionAsync();
    onPick(opt.model === "default" ? "" : opt.model, opt.effort);
    setEffortExpanded(false);
  };

  return (
    <Modal visible={visible} transparent animationType="none" statusBarTranslucent onRequestClose={onClose}>
      <View style={s.modalRoot}>
        <Animated.View style={[s.backdrop, backdropStyle]}>
          <Pressable accessibilityRole="button" accessibilityLabel="Dismiss model picker" onPress={onClose} style={StyleSheet.absoluteFill} />
        </Animated.View>
        <Animated.View style={[s.sheet, { backgroundColor: c.shell, paddingBottom: Math.max(bottom, 16) + 8 }, sheetStyle]}>
          <View style={[s.grabber, { backgroundColor: c.hairline }]} />
          <View style={s.header}>
            <CloseSheetButton onPress={onClose} />
            <Text style={[s.title, { color: c.text }]}>Model</Text>
            <View style={s.headerSpacer} />
          </View>

          <ScrollView style={s.scroll} contentContainerStyle={s.body} showsVerticalScrollIndicator={false}>
            {providers && providers.list.length > 1 && <ProviderRow providers={providers} />}
            {families.length > 0 && <ModelFamilyCard families={families} activeFamilyId={currentFamily?.id} onSelect={selectFamily} />}
            {currentFamily && currentFamily.efforts.length > 0 && (
              <EffortCard efforts={currentFamily.efforts} activeLabel={activeEffortLabel} expanded={effortExpanded} onToggle={() => setEffortExpanded((v) => !v)} onSelect={selectEffort} />
            )}
          </ScrollView>
        </Animated.View>
      </View>
    </Modal>
  );
}

function ProviderRow({ providers }: { providers: ProviderSwitch }) {
  const c = useColors();
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.providerStrip}>
      {providers.list.map((p) => {
        const active = p.id === providers.active;
        return (
          <PressableScale
            key={p.id}
            accessibilityLabel={p.label}
            accessibilityState={{ selected: active }}
            onPress={() => {
              if (!active) void Haptics.selectionAsync();
              providers.onPick(p.id);
            }}
            style={[
              s.providerPill,
              {
                backgroundColor: active ? c.selected : c.card,
                borderColor: active ? c.open : c.border,
              },
            ]}
          >
            <Text style={[s.providerLabel, { color: c.text }]}>{p.label}</Text>
          </PressableScale>
        );
      })}
    </ScrollView>
  );
}

function CloseSheetButton({ onPress }: { onPress: () => void }) {
  const c = useColors();
  return (
    <PressableScale onPress={onPress} accessibilityLabel="Close model picker" style={s.closeHit}>
      {LIQUID ? (
        <GlassSurface style={s.closeCircle}>
          <Icon icon={X} size={18} color={c.text} />
        </GlassSurface>
      ) : (
        <View style={[s.closeCircle, { backgroundColor: c.fill }]}>
          <Icon icon={X} size={18} color={c.text} />
        </View>
      )}
    </PressableScale>
  );
}

function ModelFamilyCard({ families, activeFamilyId, onSelect }: { families: ModelFamily[]; activeFamilyId?: string; onSelect: (fam: ModelFamily) => void }) {
  const c = useColors();
  return (
    <View style={[s.card, { backgroundColor: c.card }]}>
      {families.map((fam, i) => {
        const selected = fam.id === activeFamilyId;
        return (
          <View key={fam.id}>
            {i > 0 && <View style={[s.divider, { backgroundColor: c.hairline }]} />}
            <Pressable accessibilityRole="button" accessibilityState={{ selected }} onPress={() => onSelect(fam)} style={({ pressed }) => [s.row, pressed && { backgroundColor: c.fill }]}>
              <View style={s.rowText}>
                <Text numberOfLines={1} style={[s.modelName, { color: c.text }]}>
                  {fam.name}
                </Text>
              </View>
              {selected && <Icon icon={Check} size={18} color={c.brand} />}
            </Pressable>
          </View>
        );
      })}
    </View>
  );
}

function EffortCard({
  efforts,
  activeLabel,
  expanded,
  onToggle,
  onSelect,
}: {
  efforts: EffortOption[];
  activeLabel?: string;
  expanded: boolean;
  onToggle: () => void;
  onSelect: (opt: EffortOption) => void;
}) {
  const c = useColors();
  return (
    <View style={[s.card, { backgroundColor: c.card }]}>
      <Pressable accessibilityRole="button" onPress={onToggle} style={({ pressed }) => [s.effortRow, pressed && { backgroundColor: c.fill }]}>
        <Text style={[s.effortLabel, { color: c.text }]}>Effort</Text>
        <View style={s.effortRight}>
          <Text style={[s.effortValue, { color: c.muted }]}>{activeLabel ?? efforts[0]?.label}</Text>
          <Icon icon={ChevronRight} size={16} color={c.subtle} />
        </View>
      </Pressable>

      {expanded &&
        efforts.map((opt) => {
          const selected = opt.label.toLowerCase() === (activeLabel ?? "").toLowerCase();
          return (
            <View key={`${opt.model}-${opt.label}`}>
              <View style={[s.divider, { backgroundColor: c.hairline }]} />
              <Pressable accessibilityRole="button" accessibilityState={{ selected }} onPress={() => onSelect(opt)} style={({ pressed }) => [s.subRow, pressed && { backgroundColor: c.fill }]}>
                <Text style={[s.subLabel, { color: c.text }]}>{opt.label}</Text>
                {selected && <Icon icon={Check} size={17} color={c.brand} />}
              </Pressable>
            </View>
          );
        })}
    </View>
  );
}

const s = StyleSheet.create({
  modalRoot: { flex: 1, justifyContent: "flex-end" },
  backdrop: { ...StyleSheet.absoluteFill, backgroundColor: "rgba(0,0,0,0.42)" },
  sheet: {
    borderTopLeftRadius: 30,
    borderTopRightRadius: 30,
    borderCurve: "continuous",
    maxHeight: "75%",
    paddingTop: 10,
  },
  grabber: { alignSelf: "center", width: 38, height: 4, borderRadius: 2, marginBottom: 8 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingBottom: 14,
  },
  closeHit: { width: HEADER_BUTTON, height: HEADER_BUTTON },
  closeCircle: {
    width: HEADER_BUTTON,
    height: HEADER_BUTTON,
    borderRadius: HEADER_BUTTON / 2,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  title: { fontSize: 18, fontWeight: "600", letterSpacing: -0.2 },
  headerSpacer: { width: HEADER_BUTTON, height: HEADER_BUTTON },
  scroll: { flexGrow: 0 },
  body: { paddingHorizontal: 16, gap: 14, paddingBottom: 8 },
  providerStrip: { gap: 8 },
  providerPill: {
    height: 38,
    paddingHorizontal: 16,
    borderRadius: 19,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  providerLabel: { fontSize: 15, fontWeight: "500" },
  card: { borderRadius: 20, borderCurve: "continuous", overflow: "hidden" },
  divider: { height: StyleSheet.hairlineWidth, marginLeft: 18 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 56,
    paddingHorizontal: 18,
    paddingVertical: 14,
    gap: 12,
  },
  rowText: { flex: 1, minWidth: 0, gap: 2 },
  modelName: { fontSize: 16.5, lineHeight: 22, fontWeight: "500" },
  effortRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 54,
    paddingHorizontal: 18,
  },
  effortLabel: { fontSize: 16.5, fontWeight: "500" },
  effortRight: { flexDirection: "row", alignItems: "center", gap: 6 },
  effortValue: { fontSize: 16, fontWeight: "400" },
  subRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 48,
    paddingHorizontal: 22,
  },
  subLabel: { fontSize: 15.5, fontWeight: "400" },
});

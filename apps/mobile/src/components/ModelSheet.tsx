import * as Haptics from "expo-haptics";
import { useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { PressableScale } from "@/components/HeaderChrome";
import { Icon } from "@/components/Icon";
import { Check, ChevronRight } from "@/components/icons";
import { SheetHeader } from "@/components/SheetChrome";
import { useNativeSheet } from "@/lib/sheetStore";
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

export type ModelSheetContentProps = {
  model?: ThreadModel;
  providers?: ProviderSwitch;
  onPick: (model: string, effort?: string) => void;
  onClose: () => void;
};

/**
 * Native iOS `formSheet` model + thinking-effort picker (backed by UISheetPresentationController).
 */
export function ModelSheet({ visible, ...rest }: ModelSheetContentProps & { visible: boolean }) {
  useNativeSheet("model", "/sheet/model", visible && !!(rest.model || rest.providers), rest);
  return null;
}

/**
 * Renders directly as a root ScrollView so react-native-screens sizes it to the exact `formSheet` detent
 * without overlapping the header or hijacking the horizontal provider strip.
 */
export function ModelSheetContent({ model, providers, onPick, onClose }: ModelSheetContentProps) {
  const c = useColors();
  const { bottom } = useSafeAreaInsets();
  const [effortExpanded, setEffortExpanded] = useState(false);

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
    <ScrollView
      style={[s.scroll, { backgroundColor: c.shell }]}
      contentContainerStyle={[s.content, { paddingBottom: Math.max(bottom, 16) + 12 }]}
      showsVerticalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
    >
      <SheetHeader title="Model" closeLabel="Close model picker" onClose={onClose} />
      <View style={s.body}>
        {providers && providers.list.length > 1 && <ProviderRow providers={providers} />}
        {families.length > 0 && <ModelFamilyCard families={families} activeFamilyId={currentFamily?.id} onSelect={selectFamily} />}
        {currentFamily && currentFamily.efforts.length > 0 && (
          <EffortCard efforts={currentFamily.efforts} activeLabel={activeEffortLabel} expanded={effortExpanded} onToggle={() => setEffortExpanded((v) => !v)} onSelect={selectEffort} />
        )}
      </View>
    </ScrollView>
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
                backgroundColor: active ? c.text : c.card,
                borderColor: active ? c.text : c.hairline,
              },
            ]}
          >
            <Text style={[s.providerLabel, { color: active ? c.card : c.text }]}>{p.label}</Text>
          </PressableScale>
        );
      })}
    </ScrollView>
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
          <View style={expanded ? s.chevronDown : undefined}>
            <Icon icon={ChevronRight} size={16} color={c.subtle} />
          </View>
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
  scroll: { flex: 1 },
  content: { flexGrow: 1 },
  body: { paddingHorizontal: 16, gap: 14 },
  providerStrip: { gap: 8, paddingVertical: 2 },
  providerPill: {
    height: 36,
    paddingHorizontal: 15,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
  },
  providerLabel: { fontSize: 14.5, fontWeight: "500" },
  card: { borderRadius: 20, borderCurve: "continuous", overflow: "hidden" },
  divider: { height: StyleSheet.hairlineWidth, marginLeft: 18 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 52,
    paddingHorizontal: 18,
    paddingVertical: 12,
    gap: 12,
  },
  rowText: { flex: 1, minWidth: 0, gap: 2 },
  modelName: { fontSize: 16, lineHeight: 22, fontWeight: "500" },
  effortRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 52,
    paddingHorizontal: 18,
  },
  effortLabel: { fontSize: 16, fontWeight: "500" },
  effortRight: { flexDirection: "row", alignItems: "center", gap: 6 },
  effortValue: { fontSize: 15.5, fontWeight: "400" },
  chevronDown: { transform: [{ rotate: "90deg" }] },
  subRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 46,
    paddingHorizontal: 22,
  },
  subLabel: { fontSize: 15, fontWeight: "400" },
});

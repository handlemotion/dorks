import type { Dork } from "@dorks/client";
import { Button, Divider, Host, Menu, Picker, RNHostView, Text as UIText } from "@expo/ui/swift-ui";
import { accessibilityLabel, tag } from "@expo/ui/swift-ui/modifiers";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { DorkFace } from "@/components/DorkFace";
import { dorkIconState } from "@/components/DorkIcon";
import { GlassSurface } from "@/components/Glass";
import { faceSeedOf } from "@/lib/screenKind";
import { type as size, useColors } from "@/lib/theme";

/** How many dorks the row shows, the current one included; the menu lists them all. */
const SHOWN = 4;
const SIBLING = 30;

const nameOf = (dork: Dork) => dork.title || "New dork";

/** The pages around the current one, in pager order: as many before it as fit, the rest after. */
function windowOf(count: number, index: number) {
  const size = Math.min(count, SHOWN);
  const start = Math.max(0, Math.min(index - Math.floor((size - 1) / 2), count - size));
  return { start, end: start + size };
}

/**
 * The home's title: the dorks as tabs in one glass capsule, in the pager's order. The current one is its face and name on a filled
 * segment; tapping it opens
 * the system menu (UIMenu through SwiftUI) with every dork, the current one checked, and New dork. Its siblings sit beside it as small
 * faces, each with a dot while it has something unread; tapping one goes to it, as a swipe does.
 */
export function DorkSwitcher({ dorks, index, onSelect, onNew }: { dorks: Dork[]; index: number; onSelect: (index: number) => void; onNew: () => void }) {
  const c = useColors();
  const current = dorks[index];
  if (!current) return null;
  const { start, end } = windowOf(dorks.length, index);
  const sibling = (dork: Dork, i: number) => (
    <Pressable
      key={dork.id}
      accessibilityRole="button"
      accessibilityLabel={[nameOf(dork), dork.unread && "unread", dork.needsAttention && "needs you"].filter(Boolean).join(", ")}
      hitSlop={6}
      onPress={() => onSelect(i)}
      style={({ pressed }) => [s.sibling, pressed && s.pressed]}
    >
      <DorkFace seed={faceSeedOf(dork)} state={dorkIconState(dork.state, { attention: dork.needsAttention, unread: dork.unread })} size={SIBLING} label="" />
      {(dork.unread || dork.needsAttention) && <View style={[s.dot, { backgroundColor: c.brand, borderColor: c.thread }]} />}
    </Pressable>
  );
  const segment = (
    <View style={[s.current, { backgroundColor: c.selected }]}>
      <DorkFace seed={faceSeedOf(current)} state={dorkIconState(current.state, { attention: current.needsAttention })} size={SIBLING} label="" />
      <Text numberOfLines={1} maxFontSizeMultiplier={1.4} style={[s.name, { color: c.text }]}>
        {nameOf(current)}
      </Text>
    </View>
  );
  return (
    <GlassSurface interactive style={s.row}>
      {dorks.slice(start, index).map((d, i) => sibling(d, start + i))}
      <Host matchContents>
        <Menu modifiers={[accessibilityLabel(`${nameOf(current)}, switch dork`)]} label={<RNHostView matchContents>{segment}</RNHostView>}>
          <Picker selection={current.id} onSelectionChange={(id: string) => onSelect(dorks.findIndex((d) => d.id === id))}>
            {dorks.map((d) => (
              <UIText key={d.id} modifiers={[tag(d.id)]}>
                {nameOf(d)}
              </UIText>
            ))}
          </Picker>
          <Divider />
          <Button label="New dork" systemImage="plus" onPress={onNew} />
        </Menu>
      </Host>
      {dorks.slice(index + 1, end).map((d, i) => sibling(d, index + 1 + i))}
    </GlassSurface>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 2, height: 44, borderRadius: 22, paddingHorizontal: 4, maxWidth: 274 },
  current: { flexDirection: "row", alignItems: "center", gap: 7, height: 36, borderRadius: 18, paddingLeft: 3, paddingRight: 12, maxWidth: 140 },
  name: { flexShrink: 1, minWidth: 0, fontSize: size.ui, lineHeight: 18, fontWeight: "500" },
  sibling: { width: 36, height: 36, alignItems: "center", justifyContent: "center", transitionProperty: "transform", transitionDuration: 120, transitionTimingFunction: "ease-out" },
  pressed: { transform: [{ scale: 0.92 }] },
  dot: { position: "absolute", top: 1, right: 0, width: 10, height: 10, borderRadius: 5, borderWidth: 2 },
});

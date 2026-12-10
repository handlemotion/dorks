import type { Dork } from "@dorks/client";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Animated from "react-native-reanimated";
import { DorkFace } from "@/components/DorkFace";
import { DORK_ICON_LABEL, DorkIcon, dorkIconState } from "@/components/DorkIcon";
import { GlassSurface } from "@/components/Glass";
import { faceSeedOf } from "@/lib/screenKind";
import { type as size, useColors } from "@/lib/theme";

/**
 * A thread's title, floating in a glass pill at the top centre, as Muse shows its bot: a dork's face and name with what it is doing
 * under it; a worker's state mark and title. Tapping a dork's opens its Details, as a contact's name does in Messages.
 */
export function ThreadTitle({ dork, title, dorkThread, onPress }: { dork?: Dork; title: string; dorkThread: boolean; onPress?: () => void }) {
  const c = useColors();
  const state = dorkIconState(dork?.state, { attention: dork?.needsAttention });
  const status = dork?.needsAttention ? "Needs you" : DORK_ICON_LABEL[state];
  const body = (
    <GlassSurface interactive={!!onPress} style={s.pill}>
      {dork && dorkThread ? <DorkFace seed={faceSeedOf(dork)} state={state} size={30} label="" /> : <DorkIcon state={state} size={15} />}
      <View style={s.text}>
        <Text numberOfLines={1} maxFontSizeMultiplier={1.4} style={[s.name, { color: c.text }]}>
          {title}
        </Text>
        {dork ? (
          <Text numberOfLines={1} maxFontSizeMultiplier={1.4} style={[s.status, { color: c.muted }]}>
            {status}
          </Text>
        ) : null}
      </View>
    </GlassSurface>
  );
  if (!onPress) return body;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${title}, ${status}`} accessibilityHint="Opens details" onPress={onPress}>
      {({ pressed }) => <Animated.View style={[s.press, pressed && s.pressed]}>{body}</Animated.View>}
    </Pressable>
  );
}

const s = StyleSheet.create({
  pill: { flexDirection: "row", alignItems: "center", gap: 8, height: 44, borderRadius: 22, paddingLeft: 7, paddingRight: 16, maxWidth: 250 },
  text: { flexShrink: 1, minWidth: 0 },
  name: { fontSize: size.ui, lineHeight: 18, fontWeight: "600" },
  status: { fontSize: 11, lineHeight: 14 },
  press: { transitionProperty: "transform", transitionDuration: 120, transitionTimingFunction: "ease-out" },
  pressed: { transform: [{ scale: 0.97 }] },
});

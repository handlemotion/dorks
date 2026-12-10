import Square from "lucide-react-native/icons/square";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";
import { Icon, SendArrow } from "@/components/Icon";
import { composerControl, useColors } from "@/lib/theme";

const { height: ACTION_SIZE, sendWidth: SEND_WIDTH, target: ACTION_TARGET } = composerControl;

/** The composer's round controls: a 44pt target around a 32pt button. */
export const controls = StyleSheet.create({
  target: { width: ACTION_TARGET, height: ACTION_TARGET, alignItems: "center", justifyContent: "center" },
  button: { width: ACTION_SIZE, height: ACTION_SIZE, borderRadius: ACTION_SIZE / 2, alignItems: "center", justifyContent: "center" },
});

/** Send, or Stop while a turn runs and the box is empty. In a dork's thread it wears the dork's colour (`accent`); elsewhere, ink. */
export function SendButton({
  accent,
  disabled,
  sending,
  stopping,
  onPress,
  onLongPress,
}: {
  accent?: string;
  disabled: boolean;
  sending: boolean;
  stopping: boolean;
  onPress: () => void;
  onLongPress?: () => void;
}) {
  const c = useColors();
  // A dork's colours are deep in light and dark mode alike: white reads on each.
  const on = accent ? "#ffffff" : c.surface;
  return (
    <Pressable
      disabled={disabled}
      onPress={onPress}
      onLongPress={onLongPress}
      accessibilityRole="button"
      accessibilityLabel={stopping ? "Stop" : "Send"}
      accessibilityState={{ disabled, busy: sending }}
      style={controls.target}
    >
      <View style={[controls.button, s.send, { backgroundColor: disabled ? c.selected : (accent ?? c.text) }]}>
        {sending ? (
          <ActivityIndicator size="small" color={c.muted} />
        ) : (
          <View style={disabled ? s.disabledIcon : undefined}>{stopping ? <Icon icon={Square} size={12} color={on} fill /> : <SendArrow size={16} color={disabled ? c.muted : on} />}</View>
        )}
      </View>
    </Pressable>
  );
}

const s = StyleSheet.create({
  send: { width: SEND_WIDTH },
  disabledIcon: { opacity: 0.7 },
});

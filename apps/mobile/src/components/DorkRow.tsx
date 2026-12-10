import type { Dork } from "@dorks/client";
import { useDorksClient } from "@dorks/client/react";
import { Link } from "expo-router";
import { memo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Pin from "lucide-react-native/icons/pin";
import { DorkFace } from "@/components/DorkFace";
import { Glyph } from "@/components/Glass";
import { dorkIconState } from "@/components/DorkIcon";
import { SwipeToArchive } from "@/components/SwipeToArchive";
import { lastMessage, since } from "@/lib/format";
import { faceSeedOf } from "@/lib/screenKind";
import { type as size, useColors } from "@/lib/theme";

/** Dork states in which something is moving (the desktop's MOVING). */
const MOVING = new Set<Dork["state"]>(["creating", "working", "waking"]);

/**
 * A dork as a conversation in Messages: its face, its name with the time (or Needs you) at the end, and under it the last thing it
 * said, or what it says it is doing. Unread: a blue dot in the left margin and the preview in full ink. The primary wears a pin.
 * Touch and hold opens the system context menu (Details, Mark done), as Messages' conversations do; a swipe either way marks it done.
 */
export const DorkRow = memo(function DorkRow({ chat, primary, openDetails }: { chat: Dork; primary?: boolean; openDetails: (id: string) => void }) {
  const c = useColors();
  const { actions } = useDorksClient();
  const state = dorkIconState(chat.state, { attention: chat.needsAttention, unread: chat.unread });
  const unread = !!chat.unread;
  const name = chat.title || "New dork";
  const preview = (chat.needsAttention && chat.attention?.text) || chat.statusNote || lastMessage(chat.preview) || (MOVING.has(chat.state) ? "Typing…" : "");
  const archive = () => void actions.archiveDork(chat.id, true);
  return (
    <SwipeToArchive label={name} onArchive={archive}>
      <Link href={{ pathname: "/chat/[id]", params: { id: chat.id } }} asChild>
        <Link.Trigger>
          <Pressable accessibilityRole="button" accessibilityLabel={[name, primary && "primary", unread && "unread", chat.needsAttention && "needs you", preview].filter(Boolean).join(", ")}>
            {({ pressed }) => (
              <View style={[s.dork, { backgroundColor: pressed ? c.selected : c.background }]}>
                <View style={s.dot}>{unread && <View style={[s.dotFill, { backgroundColor: c.brand }]} />}</View>
                <View>
                  <DorkFace seed={faceSeedOf(chat)} state={state} size={52} />
                  {chat.icon ? (
                    <View style={[s.corner, { backgroundColor: c.background }]}>
                      <Text style={s.cornerEmoji}>{chat.icon}</Text>
                    </View>
                  ) : null}
                </View>
                <View style={s.dorkText}>
                  <View style={s.dorkTop}>
                    <Text numberOfLines={1} style={[s.dorkName, { color: c.text }]}>
                      {name}
                    </Text>
                    {primary && <Glyph symbol="pin.fill" icon={Pin} size={11} color={c.muted} />}
                    <Text style={[s.when, { color: chat.needsAttention ? c.text : c.muted }, chat.needsAttention && s.whenStrong]}>
                      {chat.needsAttention ? "Needs you" : since(chat.lastActivityAt)}
                    </Text>
                  </View>
                  <Text numberOfLines={2} style={[s.preview, { color: unread ? c.text : c.muted }]}>
                    {preview}
                  </Text>
                </View>
              </View>
            )}
          </Pressable>
        </Link.Trigger>
        <Link.Menu>
          <Link.MenuAction icon="info.circle" onPress={() => openDetails(chat.id)}>
            Details
          </Link.MenuAction>
          <Link.MenuAction icon="checkmark.circle" onPress={archive}>
            Mark done
          </Link.MenuAction>
        </Link.Menu>
      </Link>
    </SwipeToArchive>
  );
});

const s = StyleSheet.create({
  dork: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 76, paddingVertical: 10, paddingRight: 12, borderRadius: 18 },
  dot: { width: 12, alignItems: "flex-end", justifyContent: "center" },
  dotFill: { width: 9, height: 9, borderRadius: 4.5 },
  corner: { position: "absolute", right: -3, bottom: -3, width: 22, height: 22, borderRadius: 11, alignItems: "center", justifyContent: "center" },
  cornerEmoji: { fontSize: 13, lineHeight: 16 },
  dorkText: { flex: 1, minWidth: 0, gap: 2 },
  dorkTop: { flexDirection: "row", alignItems: "center", gap: 6 },
  dorkName: { flex: 1, fontSize: size.message, fontWeight: "500" },
  when: { fontSize: size.small, fontVariant: ["tabular-nums"] },
  whenStrong: { fontWeight: "500" },
  preview: { fontSize: size.ui - 1, lineHeight: 19 },
});

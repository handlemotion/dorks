import type { Dork } from "@dorks/client";
import type { SessionPr } from "@dorks/shared";
import GitCompareArrows from "lucide-react-native/icons/git-compare-arrows";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { DorkFace } from "@/components/DorkFace";
import { Glyph } from "@/components/Glass";
import { Icon, PrIcon } from "@/components/Icon";
import { dorkFaceState } from "@/lib/dorkState";
import { repoName } from "@/lib/format";
import { prColor, type as size, useColors } from "@/lib/theme";

/** One of a dork's workers in its Details: the state mark, the title over its repository, and its pull requests. */
export function WorkerRow({ worker, onPress }: { worker: Dork; onPress: () => void }) {
  const c = useColors();
  const state = dorkFaceState(worker.state, { attention: worker.needsAttention, unread: worker.unread });
  const title = worker.title || "New worker";
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={title} onPress={onPress} style={({ pressed }) => [s.row, pressed && { backgroundColor: c.selected }]}>
      <View style={s.icon}>{worker.icon ? <Text style={s.emoji}>{worker.icon}</Text> : <DorkFace fill="none" seed={worker.id} state={state} size={16} label="" />}</View>
      <View style={s.text}>
        <Text numberOfLines={1} style={[s.title, { color: c.text }]}>
          {title}
        </Text>
        {worker.repo ? (
          <Text numberOfLines={1} style={[s.repo, { color: c.muted }]}>
            {repoName(worker.repo)}
          </Text>
        ) : null}
      </View>
      <PrBadge chat={worker} />
      <Glyph symbol="chevron.right" icon={ChevronRight} size={12} color={c.subtle} weight="semibold" />
    </Pressable>
  );
}

/** The chat's pull requests at the row's end, as on desktop: `#227` for one, a count for several, coloured by the one in flight. */
function PrBadge({ chat }: { chat: Dork }) {
  const c = useColors();
  const prs: Partial<SessionPr>[] = chat.prs?.length ? chat.prs : chat.prUrl ? [{ url: chat.prUrl, number: Number(/\/pull\/(\d+)/.exec(chat.prUrl)?.[1]) || undefined, state: chat.prState }] : [];
  if (!prs.length) return null;
  const lead = prs.filter((p) => p.state === "open").pop() ?? prs[prs.length - 1];
  const color = prColor(c, lead.state);
  const conflict = prs.some((p) => p.state === "open" && p.conflict);
  const shipping = prs.some((p) => p.ship?.status === "watching");
  return (
    <View style={s.badge}>
      {conflict && <Icon icon={GitCompareArrows} size={12} color={c.closed} label="Merge conflicts" />}
      {prs.length === 1 && prs[0].number ? (
        <Text style={[s.badgeText, { color }]}>#{prs[0].number}</Text>
      ) : (
        <>
          <Text style={[s.badgeText, { color }]}>{prs.length}</Text>
          <PrIcon state={lead.state} size={12} />
        </>
      )}
      {shipping && <ActivityIndicator size="small" color={c.muted} style={s.shipping} />}
    </View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 52, paddingHorizontal: 16, paddingVertical: 8 },
  icon: { width: 22, alignItems: "center", justifyContent: "center" },
  emoji: { fontSize: 15, lineHeight: 18 },
  text: { flex: 1, minWidth: 0, gap: 1 },
  title: { fontSize: size.ui },
  repo: { fontSize: size.small },
  badge: { flexDirection: "row", alignItems: "center", gap: 4 },
  badgeText: { fontSize: size.small, fontVariant: ["tabular-nums"] },
  shipping: { transform: [{ scale: 0.7 }] },
});

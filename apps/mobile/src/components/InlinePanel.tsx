import type { Dork } from "@dorks/client";
import { useDorks } from "@dorks/client/react";
import * as Haptics from "expo-haptics";
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { DorkFace } from "@/components/DorkFace";
import { Icon } from "@/components/Icon";
import { CircleCheck, Pin } from "@/components/icons";
import { SessionThread, type SessionThreadHandle } from "@/components/SessionThread";
import { WorkerRow } from "@/components/WorkerRow";
import { dorkFaceState } from "@/lib/dorkState";
import { faceSeedOf, isDork, primaryDorkOf } from "@/lib/screenKind";
import { type as size, useColors } from "@/lib/theme";

/**
 * Renders the active inline chat tab (PRs, Artifacts, Changes for workers; Workers, Details for dorks)
 * directly inside the main island so swiping between tabs feels like swiping inside the chat itself.
 */
export function InlinePanel({
  chat,
  active,
  panelKey,
  dorkTab,
  topInset,
  bottomInset,
  onSelectSession,
  onArchive,
}: {
  chat?: Dork;
  active: boolean;
  panelKey?: string;
  dorkTab?: "workers" | "details";
  topInset: number;
  bottomInset: number;
  onSelectSession: (id: string) => void;
  onArchive: (dork: Dork) => void;
}) {
  const c = useColors();
  const all = useDorks(false);
  const dorkThread = !!chat && isDork(chat);
  const primary = useMemo(() => primaryDorkOf(all), [all]);
  const workers = useMemo(
    () => (dorkThread && chat ? (all ?? []).filter((d) => d.parentId === chat.id && !d.archived).sort((a, b) => b.lastActivityAt - a.lastActivityAt) : []),
    [all, chat, dorkThread],
  );

  // Mount the worker details WebView lazily once the user navigates to a non-chat tab, then switch tabs in-place.
  const [mountedFor, setMountedFor] = useState<string | null>(null);
  const panelThread = useRef<SessionThreadHandle>(null);

  useEffect(() => {
    if (active && chat && !dorkThread && mountedFor !== chat.id) {
      setMountedFor(chat.id);
    }
  }, [active, chat, dorkThread, mountedFor]);

  useEffect(() => {
    if (!dorkThread && mountedFor === chat?.id && panelKey) {
      panelThread.current?.send({ kind: "selectPanel", key: panelKey });
    }
  }, [dorkThread, mountedFor, chat?.id, panelKey]);

  if (!chat) return null;

  if (dorkThread) {
    const isPrimary = primary?.id === chat.id;
    const state = dorkFaceState(chat.state, { attention: chat.needsAttention, unread: chat.unread });
    return (
      <ScrollView
        style={[s.scroll, { backgroundColor: c.island }]}
        keyboardDismissMode="on-drag"
        contentContainerStyle={[s.body, { paddingTop: topInset + 8, paddingBottom: bottomInset + 16 }]}
        showsVerticalScrollIndicator={false}
      >
        {dorkTab === "details" ? (
          <DorkDetailsCard chat={chat} isPrimary={isPrimary} state={state} onArchive={onArchive} />
        ) : (
          <View style={[s.card, { backgroundColor: c.card }]}>
            {workers.length > 0 ? (
              workers.map((worker, i) => (
                <View key={worker.id}>
                  {i > 0 && <View style={[s.rule, { backgroundColor: c.hairline }]} />}
                  <WorkerRow
                    worker={worker}
                    onPress={() => {
                      void Haptics.selectionAsync();
                      onSelectSession(worker.id);
                    }}
                  />
                </View>
              ))
            ) : (
              <Text style={[s.emptyWorkers, { color: c.muted }]}>No workers yet.</Text>
            )}
          </View>
        )}
      </ScrollView>
    );
  }

  return (
    <View style={[s.host, { backgroundColor: c.island }]}>
      {mountedFor === chat.id && (
        <SessionThread
          key={chat.id}
          ref={panelThread}
          id={chat.id}
          initialPanel={panelKey ?? "progress"}
          insets={{ top: topInset, bottom: bottomInset }}
          focused={active}
          onSelectSession={onSelectSession}
        />
      )}
    </View>
  );
}

function DorkDetailsCard({ chat, isPrimary, state, onArchive }: { chat: Dork; isPrimary: boolean; state: ReturnType<typeof dorkFaceState>; onArchive: (dork: Dork) => void }) {
  const c = useColors();
  return (
    <>
      <View style={[s.card, { backgroundColor: c.card }]}>
        <View style={s.identity}>
          <DorkFace fill="none" seed={faceSeedOf(chat)} state={state} size={40} label="" />
          <View style={s.identityText}>
            <Text numberOfLines={2} style={[s.identityName, { color: c.text }]}>
              {chat.title || "New dork"}
            </Text>
            {isPrimary && (
              <View style={[s.chip, { backgroundColor: c.selected }]}>
                <Icon icon={Pin} size={11} color={c.muted} />
                <Text style={[s.chipText, { color: c.muted }]}>Primary</Text>
              </View>
            )}
          </View>
        </View>
      </View>
      {!isPrimary && (
        <View style={[s.card, { backgroundColor: c.card }]}>
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
              onArchive(chat);
            }}
            style={({ pressed }) => [s.actionRow, pressed && { backgroundColor: c.selected }]}
          >
            <Icon icon={CircleCheck} size={19} color={c.danger} />
            <Text style={[s.actionLabel, { color: c.danger }]}>Mark done</Text>
          </Pressable>
        </View>
      )}
    </>
  );
}

const s = StyleSheet.create({
  host: { flex: 1 },
  scroll: { flex: 1 },
  body: { paddingHorizontal: 16, gap: 12 },
  card: { borderRadius: 16, borderCurve: "continuous", overflow: "hidden" },
  identity: { flexDirection: "row", alignItems: "center", gap: 14, padding: 16 },
  identityText: { flex: 1, minWidth: 0, gap: 4, alignItems: "flex-start" },
  identityName: { fontSize: 17, lineHeight: 22, fontWeight: "500" },
  chip: { flexDirection: "row", alignItems: "center", gap: 4, height: 22, paddingHorizontal: 8, borderRadius: 11 },
  chipText: { fontSize: 12, fontWeight: "500" },
  emptyWorkers: { padding: 16, fontSize: size.ui },
  rule: { height: StyleSheet.hairlineWidth, marginLeft: 50 },
  actionRow: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 50, paddingHorizontal: 16 },
  actionLabel: { fontSize: 16, lineHeight: 22 },
});

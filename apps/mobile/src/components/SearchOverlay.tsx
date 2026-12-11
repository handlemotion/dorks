import type { Dork, MessageHit } from "@dorks/client";
import { useDorks, useDorksClient } from "@dorks/client/react";
import { Host, TextField, useNativeState, type TextFieldRef } from "@expo/ui/swift-ui";
import { accessibilityLabel, autocorrectionDisabled, keyboardType, onSubmit, submitLabel, textInputAutocapitalization } from "@expo/ui/swift-ui/modifiers";
import { BlurView } from "expo-blur";
import * as Haptics from "expo-haptics";
import Bell from "lucide-react-native/icons/bell";
import Clock from "lucide-react-native/icons/clock";
import CreditCard from "lucide-react-native/icons/credit-card";
import KeyRound from "lucide-react-native/icons/key-round";
import GitBranch from "lucide-react-native/icons/git-branch";
import Mail from "lucide-react-native/icons/mail";
import Puzzle from "lucide-react-native/icons/puzzle";
import Settings from "lucide-react-native/icons/settings";
import User from "lucide-react-native/icons/user";
import MessageCircle from "lucide-react-native/icons/message-circle";
import Search from "lucide-react-native/icons/search";
import X from "lucide-react-native/icons/x";
import type { SFSymbol } from "expo-symbols";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import Animated, { Easing, FadeIn, FadeOut } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DorkFace } from "@/components/DorkFace";
import { dorkFaceState } from "@/lib/dorkState";
import { Glyph } from "@/components/Glass";
import { PrIcon, type LucideIcon } from "@/components/Icon";
import { useShowsAutomations } from "@/components/OrgSwitcher";
import { ago, repoName } from "@/lib/format";
import { readLaunchCache, writeLaunchCache } from "@/lib/launchCache";
import { dorkPagesOf, faceSeedOf, isDork } from "@/lib/screenKind";
import { APP_PAGES, bestOf, messageHits, remember, searchLocal, searchPages, type AppPageId, type Hit, type Span } from "@/lib/search";
import { type as size, useColors, useIsDark } from "@/lib/theme";
import { useWorkspace } from "@/lib/workspaces";

/** How long typing pauses before the workspace's message search is asked; dorks, workers and pull requests match on every key. */
const MESSAGE_DELAY = 140;
const RECENT = "recent-searches";
/** Spotlight's arrival: the blur and the field fade in quickly, ease-out; leaving is a little quicker. */
/** Each app page's mark, as its row on the account page has it. */
const PAGE_GLYPH: Record<AppPageId, { symbol: SFSymbol; icon: LucideIcon }> = {
  account: { symbol: "person.crop.circle", icon: User },
  settings: { symbol: "gearshape", icon: Settings },
  customize: { symbol: "puzzlepiece.extension", icon: Puzzle },
  automations: { symbol: "clock.arrow.circlepath", icon: Clock },
  github: { symbol: "chevron.left.forwardslash.chevron.right", icon: GitBranch },
  vault: { symbol: "key", icon: KeyRound },
  plan: { symbol: "creditcard", icon: CreditCard },
  invite: { symbol: "envelope", icon: Mail },
  notifications: { symbol: "bell", icon: Bell },
};
const ENTER = FadeIn.duration(180).easing(Easing.out(Easing.quad));
const EXIT = FadeOut.duration(140).easing(Easing.out(Easing.quad));

/**
 * Search, iOS Spotlight's way: the page blurs behind a field that already has the keyboard. Before you type, your dorks' faces (a tap
 * opens one), your recent searches and the app's pages; as you type, dorks, workers, pull requests and pages at once (from the list the
 * app holds; the group whose best hit matches best comes first), then the messages that match from the workspace's search
 * (GET /api/search) a moment later. So it is also the way around the app: "skills" finds Plugins, "sign out" your account. The first
 * result is the top hit: Return opens it. Opening a result remembers the search. Cancel closes it.
 */
export function SearchOverlay({ onClose, onOpen, onOpenPage }: { onClose: () => void; onOpen: (id: string, dork: Dork | undefined) => void; onOpenPage: (id: AppPageId) => void }) {
  const c = useColors();
  const dark = useIsDark();
  const { top, bottom } = useSafeAreaInsets();
  const { user } = useWorkspace();
  const dorks = useDorks();
  const { actions } = useDorksClient();
  const [query, setQuery] = useState("");
  const [recent, setRecent] = useState<string[]>(() => {
    const saved = readLaunchCache(user.id, RECENT);
    return Array.isArray(saved) ? saved.filter((q): q is string => typeof q === "string") : [];
  });
  const local = useMemo(() => searchLocal(dorks, query), [dorks, query]);
  const automations = useShowsAutomations();
  const appPages = useMemo(() => APP_PAGES.filter((p) => p.id !== "automations" || automations), [automations]);
  const pageHits = useMemo(() => searchPages(appPages, query), [appPages, query]);
  const [messages, setMessages] = useState<{ q: string; hits: MessageHit[] }>();
  const [asking, setAsking] = useState(false);
  const asked = useRef(0);
  const q = query.trim();
  useEffect(() => {
    const n = ++asked.current;
    if (q.length < 2) {
      setMessages(undefined);
      setAsking(false);
      return;
    }
    setAsking(true);
    const timer = setTimeout(() => {
      actions.searchMessages(q).then(
        (hits) => n === asked.current && (setMessages({ q, hits }), setAsking(false)),
        // A server without search (or offline): the other groups stand on their own.
        () => n === asked.current && (setMessages({ q, hits: [] }), setAsking(false)),
      );
    }, MESSAGE_DELAY);
    return () => clearTimeout(timer);
  }, [q, actions]);
  const found = useMemo(() => (messages && messages.q === q ? messageHits(messages.hits, dorks) : []), [messages, q, dorks]);
  // The groups the app answers at once rank by their best hit (in this order on a tie); messages arrive later, so they stay last.
  const all: { title: string; hits: Hit[]; busy?: boolean }[] = [
    ...[
      { title: "Dorks", hits: local.dorks },
      { title: "Workers", hits: local.workers },
      { title: "Pull requests", hits: local.prs },
      { title: "Pages", hits: q ? pageHits : [] },
    ]
      .filter((g) => g.hits.length)
      .sort((a, b) => bestOf(a.hits) - bestOf(b.hits)),
    { title: "Messages", hits: found, busy: asking },
  ];
  const groups = all.filter((g) => g.hits.length || g.busy);
  const top1 = groups.find((g) => g.hits.length)?.hits[0];

  const open = (hit: Hit) => {
    writeLaunchCache(user.id, RECENT, remember(recent, query));
    void Haptics.selectionAsync();
    if (hit.kind === "page") return onOpenPage(hit.page.id);
    onOpen(hit.dork?.id ?? (hit.kind === "message" ? hit.message.dorkId : ""), hit.dork);
  };
  const clearRecent = () => {
    setRecent([]);
    writeLaunchCache(user.id, RECENT, []);
  };
  const pages = useMemo(() => dorkPagesOf(dorks).slice(0, 8), [dorks]);

  return (
    <Animated.View entering={ENTER} exiting={EXIT} style={StyleSheet.absoluteFill} accessibilityViewIsModal>
      <BlurView tint={dark ? "systemThickMaterialDark" : "systemThickMaterialLight"} intensity={100} style={StyleSheet.absoluteFill} />
      <View style={[s.bar, { paddingTop: top + 6 }]}>
        <View style={[s.field, { backgroundColor: c.selected }]}>
          <Glyph symbol="magnifyingglass" icon={Search} size={16} color={c.muted} />
          <SearchField value={query} onChange={setQuery} onSubmit={() => top1 && open(top1)} onEscape={onClose} />
          {query ? (
            <Pressable accessibilityRole="button" accessibilityLabel="Clear" hitSlop={10} onPress={() => setQuery("")} style={[s.clear, { backgroundColor: c.subtle }]}>
              <Glyph symbol="xmark" icon={X} size={9} color={c.background} weight="semibold" />
            </Pressable>
          ) : null}
        </View>
        <Pressable accessibilityRole="button" onPress={onClose} hitSlop={8} style={s.cancel}>
          <Text style={[s.cancelText, { color: c.text }]}>Cancel</Text>
        </Pressable>
      </View>
      <ScrollView style={s.fill} contentContainerStyle={[s.body, { paddingBottom: bottom + 24 }]} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" automaticallyAdjustKeyboardInsets>
        {!q ? (
          <>
            {pages.length > 0 && (
              <View style={s.faces}>
                {pages.map((d) => (
                  <Pressable key={d.id} accessibilityRole="button" accessibilityLabel={d.title || "New dork"} onPress={() => onOpen(d.id, d)} style={({ pressed }) => [s.face, pressed && s.pressed]}>
                    <DorkFace seed={faceSeedOf(d)} state={dorkFaceState(d.state, { attention: d.needsAttention, unread: d.unread })} size={52} label="" />
                    <Text numberOfLines={1} style={[s.faceName, { color: c.text }]}>
                      {d.title || "New dork"}
                    </Text>
                  </Pressable>
                ))}
              </View>
            )}
            {recent.length > 0 && (
              <Section title="Recent" action={{ label: "Clear", onPress: clearRecent }}>
                {recent.map((r) => (
                  <Row key={r} onPress={() => setQuery(r)} lead={<Glyph symbol="clock" icon={Clock} size={16} color={c.muted} />} label={r} />
                ))}
              </Section>
            )}
            <Section title="Pages">
              {pageHits.map((hit) => (
                <HitRow key={hit.key} hit={hit} top={false} onPress={() => open(hit)} />
              ))}
            </Section>
          </>
        ) : groups.length ? (
          groups.map((g) => (
            <Section key={g.title} title={g.title} busy={g.busy}>
              {g.hits.map((hit) => (
                <HitRow key={hit.key} hit={hit} top={hit === top1} onPress={() => open(hit)} />
              ))}
            </Section>
          ))
        ) : (
          <Text style={[s.none, { color: c.muted }]}>No results for “{q}”</Text>
        )}
      </ScrollView>
    </Animated.View>
  );
}

/**
 * The field, focused as it appears. On iOS it is SwiftUI's TextField, as the composer's is (React Native 0.88's TextInput can drop the
 * key typed right after the first one, react/react-native#58904, and a search is typed fast); a value set from outside (a recent
 * search, Clear) goes in through its ref. Elsewhere (the web preview) a TextInput.
 */
function SearchField({ value, onChange, onSubmit: submit, onEscape }: { value: string; onChange: (q: string) => void; onSubmit: () => void; onEscape: () => void }) {
  const c = useColors();
  const state = useNativeState(value);
  const field = useRef<TextFieldRef>(null);
  const typed = useRef(value);
  useEffect(() => {
    if (Platform.OS !== "ios" || value === typed.current) return;
    typed.current = value;
    void field.current?.setText(value);
  }, [value]);
  const placeholder = "Search";
  if (Platform.OS === "ios")
    return (
      <Host style={s.input}>
        <TextField
          ref={field}
          autoFocus
          text={state}
          placeholder={placeholder}
          onTextChange={(t) => {
            typed.current = t;
            onChange(t);
          }}
          modifiers={[submitLabel("search"), onSubmit(submit), keyboardType("web-search"), autocorrectionDisabled(), textInputAutocapitalization("never"), accessibilityLabel("Search")]}
        />
      </Host>
    );
  return (
    <TextInput
      autoFocus
      value={value}
      onChangeText={onChange}
      placeholder={placeholder}
      placeholderTextColor={c.muted}
      returnKeyType="search"
      autoCorrect={false}
      autoCapitalize="none"
      submitBehavior="submit"
      onSubmitEditing={submit}
      onKeyPress={(e) => e.nativeEvent.key === "Escape" && onEscape()}
      accessibilityLabel="Search"
      style={[s.input, s.webInput, { color: c.text }]}
    />
  );
}

function Section({ title, busy, action, children }: { title: string; busy?: boolean; action?: { label: string; onPress: () => void }; children: ReactNode }) {
  const c = useColors();
  const rows = (Array.isArray(children) ? children : [children]).filter(Boolean);
  return (
    <View style={s.section}>
      <View style={s.head}>
        <Text accessibilityRole="header" style={[s.title, { color: c.muted }]}>
          {title}
        </Text>
        {busy && <ActivityIndicator size="small" color={c.muted} style={s.busy} />}
        {action && (
          <Pressable accessibilityRole="button" hitSlop={8} onPress={action.onPress}>
            <Text style={[s.action, { color: c.brand }]}>{action.label}</Text>
          </Pressable>
        )}
      </View>
      {rows.length > 0 && (
        <View style={[s.group, { backgroundColor: c.card }]}>
          {rows.map((row, i) => (
            <View key={i}>
              {i > 0 && <View style={[s.rule, { backgroundColor: c.hairline }]} />}
              {row}
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

function Row({ lead, label, detail, spans, top, onPress, lines = 1 }: { lead: ReactNode; label: string; detail?: ReactNode; spans?: Span[]; top?: boolean; onPress: () => void; lines?: number }) {
  const c = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={top ? "Top hit: Search opens it" : undefined}
      onPress={onPress}
      style={({ pressed }) => [s.row, (pressed || top) && { backgroundColor: c.selected }]}
    >
      <View style={s.lead}>{lead}</View>
      <View style={s.text}>
        <Marked text={label} spans={spans} lines={lines} color={c.text} />
        {detail}
      </View>
    </Pressable>
  );
}

function HitRow({ hit, top, onPress }: { hit: Hit; top: boolean; onPress: () => void }) {
  const c = useColors();
  const d = hit.dork;
  const face = (dork: Dork | undefined, px: number) =>
    dork && isDork(dork) ? (
      <DorkFace seed={faceSeedOf(dork)} state={dorkFaceState(dork.state, { attention: dork.needsAttention })} size={px} label="" />
    ) : dork?.icon ? (
      <Text style={s.emoji}>{dork.icon}</Text>
    ) : (
      <DorkFace fill="none" seed={dork?.id} state={dorkFaceState(dork?.state, { attention: dork?.needsAttention, unread: dork?.unread })} size={16} label="" />
    );
  const detail = (text: string | undefined) =>
    text ? (
      <Text numberOfLines={1} style={[s.detail, { color: c.muted }]}>
        {text}
      </Text>
    ) : undefined;
  if (hit.kind === "page") {
    const g = PAGE_GLYPH[hit.page.id];
    return <Row top={top} onPress={onPress} lead={<Glyph symbol={g.symbol} icon={g.icon} size={18} color={c.text} />} label={hit.title} spans={hit.spans} detail={detail(hit.page.detail)} />;
  }
  if (hit.kind === "dork") return <Row top={top} onPress={onPress} lead={face(d, 28)} label={hit.title} spans={hit.spans} />;
  if (hit.kind === "worker") return <Row top={top} onPress={onPress} lead={face(d, 22)} label={hit.title} spans={hit.spans} detail={detail(hit.detail)} />;
  if (hit.kind === "pr")
    return (
      <Row
        top={top}
        onPress={onPress}
        lead={<PrIcon state={hit.pr.state} size={16} />}
        label={hit.title}
        spans={hit.spans}
        detail={detail(`${repoName(hit.pr.repo)} #${hit.pr.number} · ${hit.dork.title || "New worker"}`)}
      />
    );
  const chat = d?.title || (d && isDork(d) ? "New dork" : "Chat");
  const who = hit.message.role === "agent" ? chat : `You to ${chat}`;
  return (
    <Row
      top={top}
      onPress={onPress}
      lead={d ? face(d, 28) : <Glyph symbol="bubble.left" icon={MessageCircle} size={16} color={c.muted} />}
      label={hit.title}
      spans={hit.spans}
      lines={2}
      detail={detail([who, ago(hit.message.at)].filter(Boolean).join(" · "))}
    />
  );
}

/** Text with the spans that matched in the heavier of the app's two weights. */
function Marked({ text, spans = [], lines, color }: { text: string; spans?: Span[]; lines: number; color: string }) {
  const parts: ReactNode[] = [];
  let at = 0;
  spans.forEach(([a, b], i) => {
    if (a < at) return;
    if (a > at) parts.push(text.slice(at, a));
    parts.push(
      <Text key={i} style={s.match}>
        {text.slice(a, b)}
      </Text>,
    );
    at = b;
  });
  parts.push(text.slice(at));
  return (
    <Text numberOfLines={lines} style={[s.label, { color }]}>
      {parts}
    </Text>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  bar: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 12, paddingBottom: 8 },
  field: { flex: 1, flexDirection: "row", alignItems: "center", gap: 8, height: 44, borderRadius: 22, paddingHorizontal: 14 },
  input: { flex: 1, minWidth: 0, height: 44 },
  webInput: { fontSize: 17, ...(Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : {}) },
  clear: { width: 18, height: 18, borderRadius: 9, alignItems: "center", justifyContent: "center" },
  cancel: { height: 44, justifyContent: "center" },
  cancelText: { fontSize: 17 },
  body: { paddingHorizontal: 16, paddingTop: 12, gap: 20 },
  faces: { flexDirection: "row", flexWrap: "wrap", rowGap: 14 },
  face: { width: "25%", alignItems: "center", gap: 6, transitionProperty: "transform", transitionDuration: 120, transitionTimingFunction: "ease-out" },
  pressed: { transform: [{ scale: 0.96 }] },
  faceName: { fontSize: 12, lineHeight: 15, maxWidth: 76 },
  section: { gap: 8 },
  head: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 4 },
  title: { flex: 1, fontSize: size.small, fontWeight: "500" },
  busy: { transform: [{ scale: 0.7 }] },
  action: { fontSize: size.small },
  group: { borderRadius: 16, overflow: "hidden" },
  rule: { height: StyleSheet.hairlineWidth, marginLeft: 56 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 52, paddingHorizontal: 14, paddingVertical: 9 },
  lead: { width: 30, alignItems: "center", justifyContent: "center" },
  emoji: { fontSize: 17, lineHeight: 20 },
  text: { flex: 1, minWidth: 0, gap: 2 },
  label: { fontSize: size.ui, lineHeight: 20 },
  match: { fontWeight: "500" },
  detail: { fontSize: size.small, lineHeight: 17 },
  none: { fontSize: size.ui, textAlign: "center", marginTop: 40 },
});

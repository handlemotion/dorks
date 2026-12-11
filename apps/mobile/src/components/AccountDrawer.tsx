import type { CloudOrg } from "@dorks/client";
import { useOptionalDorksClient } from "@dorks/client/react";
import * as Haptics from "expo-haptics";
import { useRouter } from "expo-router";
import Check from "lucide-react-native/icons/check";
import Clock from "lucide-react-native/icons/clock";
import LogOut from "lucide-react-native/icons/log-out";
import Mail from "lucide-react-native/icons/mail";
import Puzzle from "lucide-react-native/icons/puzzle";
import Settings from "lucide-react-native/icons/settings";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import { useEffect, useState, type ReactNode } from "react";
import { BackHandler, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, { interpolate, useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import type { SFSymbol } from "expo-symbols";
import { Glyph } from "@/components/Glass";
import type { LucideIcon } from "@/components/Icon";
import { OrgMark, WorkspaceExtras } from "@/components/OrgSwitcher";
import { authClient } from "@/lib/auth";
import { type as size, useColors, useIsDark } from "@/lib/theme";
import { workspaceName } from "@/lib/workspace";
import { useWorkspace } from "@/lib/workspaces";

/**
 * The motion of a native sheet (the Details sheet over a dork, UISheetPresentationController): a critically damped spring, about half a
 * second, no bounce. Reduce Motion makes it a cut (Reanimated's default).
 */
const SPRING = { duration: 480, dampingRatio: 1 } as const;
/** How far a drag to the right, or how fast, before letting go closes it. */
const CLOSE_FRACTION = 0.33;
const CLOSE_VELOCITY = 600;

/**
 * Your account, in a drawer from the right that your avatar opens (OrgSwitcher), dressed as a dork's Details sheet: the page colour,
 * your picture and name centred at the top, then grouped rows. Your workspaces (the current one ticked), the workspace's Automations
 * and Plugins, Invitations, Settings, and Sign out last, in red as Mark done is. A tap on the dimmed page, a drag to the right or the
 * back gesture closes it; it opens and closes with a sheet's spring. It drags only from inside, never from the screen's edge, so iOS's
 * back swipe keeps the left edge.
 */
export function AccountDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const c = useColors();
  const dark = useIsDark();
  const { width } = useWindowDimensions();
  const { top, bottom } = useSafeAreaInsets();
  const W = Math.min(width - 56, 360);
  // 0: open; W: closed, off the right edge.
  const x = useSharedValue(open ? 0 : W);
  const [shown, setShown] = useState(open);
  useEffect(() => {
    if (open) setShown(true);
    x.value = withSpring(open ? 0 : W, SPRING, (done) => {
      if (done && !open) scheduleOnRN(setShown, false);
    });
  }, [open, W, x]);
  useEffect(() => {
    if (!open) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => (onClose(), true));
    return () => sub.remove();
  }, [open, onClose]);

  const pan = usePanGesture({
    // Only a drag to the right takes it; one up or down first is the list's.
    activeOffsetX: 12,
    failOffsetY: [-12, 12],
    onUpdate: (e) => {
      "worklet";
      x.value = Math.max(0, e.translationX);
    },
    onDeactivate: (e) => {
      "worklet";
      if (e.translationX > W * CLOSE_FRACTION || e.velocityX > CLOSE_VELOCITY) {
        x.value = withSpring(W, { ...SPRING, velocity: e.velocityX });
        scheduleOnRN(onClose);
      } else x.value = withSpring(0, { ...SPRING, velocity: e.velocityX });
    },
  });
  const panel = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));
  const scrim = useAnimatedStyle(() => ({ opacity: interpolate(x.value, [0, W], [1, 0], "clamp") }));
  if (!shown) return null;
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents={open ? "auto" : "none"}>
      <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: dark ? "rgba(0,0,0,0.5)" : "rgba(0,0,0,0.22)" }, scrim]}>
        <Pressable style={StyleSheet.absoluteFill} accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} />
      </Animated.View>
      <GestureDetector gesture={pan}>
        <Animated.View accessibilityViewIsModal style={[s.panel, { width: W, backgroundColor: c.background, borderColor: c.border }, panel]}>
          <View style={[s.grabber, { backgroundColor: c.subtle }]} />
          <ScrollView contentContainerStyle={[s.body, { paddingTop: top + 28, paddingBottom: bottom + 24 }]} showsVerticalScrollIndicator={false}>
            <AccountBody onClose={onClose} />
          </ScrollView>
        </Animated.View>
      </GestureDetector>
    </View>
  );
}

function AccountBody({ onClose }: { onClose: () => void }) {
  const client = useOptionalDorksClient();
  return client ? (
    <WorkspaceExtras>{(login, automations) => <Rows login={login} automations={automations} onClose={onClose} />}</WorkspaceExtras>
  ) : (
    <Rows login={null} automations={false} onClose={onClose} />
  );
}

function Rows({ login, automations, onClose }: { login: string | null; automations: boolean; onClose: () => void }) {
  const c = useColors();
  const router = useRouter();
  const client = useOptionalDorksClient();
  const { org, orgs, user, select } = useWorkspace();
  const sorted = [...(orgs ?? [])].sort((a, b) => Number(b.personal) - Number(a.personal));
  const go = (path: "/automations" | "/customize" | "/invite" | "/settings") => {
    onClose();
    router.push(path);
  };
  const pick = (o: CloudOrg) => {
    void Haptics.selectionAsync();
    onClose();
    if (o.id !== org?.id) select(o.id);
  };
  return (
    <>
      <View style={s.who}>
        <OrgMark org={undefined} login={login} size={72} />
        <Text accessibilityRole="header" numberOfLines={2} style={[s.name, { color: c.text }]}>
          {user.name || user.email}
        </Text>
        {user.name ? (
          <Text numberOfLines={1} style={[s.email, { color: c.muted }]}>
            {user.email}
          </Text>
        ) : null}
      </View>

      {sorted.length > 1 && (
        <Group>
          {sorted.map((o) => (
            <Row key={o.id} onPress={() => pick(o)} label={workspaceName(o, user)} selected={o.id === org?.id} lead={<OrgMark org={o} login={login} size={26} />} />
          ))}
        </Group>
      )}

      {(automations || !!client) && (
        <Group>
          {automations && <Row label="Automations" symbol="clock.arrow.circlepath" icon={Clock} onPress={() => go("/automations")} chevron />}
          {!!client && <Row label="Plugins" symbol="puzzlepiece.extension" icon={Puzzle} onPress={() => go("/customize")} chevron />}
        </Group>
      )}

      <Group>
        <Row label="Invitations" symbol="envelope" icon={Mail} onPress={() => go("/invite")} chevron />
        <Row label="Settings" symbol="gearshape" icon={Settings} onPress={() => go("/settings")} chevron />
      </Group>

      <Group>
        <Row
          label="Sign out"
          symbol="rectangle.portrait.and.arrow.right"
          icon={LogOut}
          danger
          onPress={() => {
            void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
            onClose();
            void authClient.signOut();
          }}
        />
      </Group>
    </>
  );
}

/** A group of rows on a card, hairlines between them, as in a dork's Details. */
function Group({ children }: { children: ReactNode }) {
  const c = useColors();
  const rows = (Array.isArray(children) ? children.flat() : [children]).filter(Boolean);
  return (
    <View style={[s.group, { backgroundColor: c.card }]}>
      {rows.map((row, i) => (
        <View key={i}>
          {i > 0 && <View style={[s.rule, { backgroundColor: c.hairline }]} />}
          {row}
        </View>
      ))}
    </View>
  );
}

function Row({
  label,
  symbol,
  icon,
  lead,
  onPress,
  selected,
  chevron,
  danger,
}: {
  label: string;
  symbol?: SFSymbol;
  icon?: LucideIcon;
  lead?: ReactNode;
  onPress: () => void;
  selected?: boolean;
  chevron?: boolean;
  danger?: boolean;
}) {
  const c = useColors();
  const color = danger ? c.danger : c.text;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={selected !== undefined ? { selected } : undefined}
      onPress={onPress}
      style={({ pressed }) => [s.row, pressed && { backgroundColor: c.selected }]}
    >
      <View style={s.lead}>{lead ?? (symbol && icon ? <Glyph symbol={symbol} icon={icon} size={18} color={color} /> : null)}</View>
      <Text numberOfLines={1} style={[s.label, { color }]}>
        {label}
      </Text>
      {selected && <Glyph symbol="checkmark" icon={Check} size={15} color={c.brand} weight="semibold" />}
      {chevron && <Glyph symbol="chevron.right" icon={ChevronRight} size={12} color={c.subtle} weight="semibold" />}
    </Pressable>
  );
}

const s = StyleSheet.create({
  // A sheet's 28pt corners on the edge it slides from; the screen's own edge keeps the other side.
  panel: { position: "absolute", top: 0, right: 0, bottom: 0, borderTopLeftRadius: 28, borderBottomLeftRadius: 28, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  // The sheet's grabber, turned to the way this one is pulled.
  grabber: { position: "absolute", left: 6, top: "50%", marginTop: -18, width: 5, height: 36, borderRadius: 2.5, opacity: 0.5, zIndex: 1 },
  body: { paddingHorizontal: 16, gap: 8 },
  who: { alignItems: "center", gap: 6, paddingBottom: 18 },
  name: { fontSize: 20, lineHeight: 26, fontWeight: "500", textAlign: "center", marginTop: 4 },
  email: { fontSize: size.small, lineHeight: 18 },
  group: { borderRadius: 16, overflow: "hidden", marginBottom: 16 },
  rule: { height: StyleSheet.hairlineWidth, marginLeft: 50 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 50, paddingHorizontal: 16 },
  lead: { width: 22, alignItems: "center", justifyContent: "center" },
  label: { flex: 1, minWidth: 0, fontSize: size.ui },
});

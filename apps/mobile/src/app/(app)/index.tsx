import { useAutomations, useDorks } from "@dorks/client/react";
import { Button, Divider } from "@expo/ui/swift-ui";
import { useRouter } from "expo-router";
import Ellipsis from "lucide-react-native/icons/ellipsis";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { FlatList, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DorkRowsSkeleton } from "@/components/Bones";
import { DorkRow } from "@/components/DorkRow";
import { FloatingBar, useBarInset } from "@/components/FloatingBar";
import { GlassMenu } from "@/components/GlassMenu";
import { OrgSwitcher } from "@/components/OrgSwitcher";
import { inboxOf, primaryDorkOf } from "@/lib/screenKind";
import { type as size, useColors } from "@/lib/theme";
import { useWorkspace } from "@/lib/workspaces";

/**
 * The inbox: the workspace's dorks as conversations in Messages, the primary pinned first (docs/research/dork-product-model-2026.md,
 * "UI"). Workers are no longer listed here; each lives in its dork's Details. There is no bar: the workspace switcher and More float as
 * glass circles over the list, which scrolls under them and fades out at the top.
 *
 * On launch the app goes straight into the primary dork's thread, pushed over the inbox, so the back button and the edge swipe come
 * here.
 */
export default function Inbox() {
  const c = useColors();
  const router = useRouter();
  const { bottom } = useSafeAreaInsets();
  const inset = useBarInset();
  const { org, name } = useWorkspace();
  const dorks = useDorks();
  const automations = useAutomations();
  const inbox = useMemo(() => inboxOf(dorks), [dorks]);
  const primary = useMemo(() => primaryDorkOf(dorks), [dorks]);
  const openDetails = useCallback((id: string) => router.push({ pathname: "/dork/[id]", params: { id } }), [router]);

  // Once per workspace (this screen remounts with each one): open the primary as soon as the list says which it is.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || !primary) return;
    opened.current = true;
    router.push({ pathname: "/chat/[id]", params: { id: primary.id } });
  }, [primary, router]);

  // Automations are a team's (a personal workspace has no always-on server); a personal one keeps the page while it still has some.
  const showAutomations = (!!org && !org.personal && org.plan === "teams") || (automations?.length ?? 0) > 0;
  return (
    <View style={[s.fill, { backgroundColor: c.background }]}>
      <FlatList
        data={inbox}
        keyExtractor={(d) => d.id}
        renderItem={({ item }) => <DorkRow chat={item} primary={item.id === primary?.id} openDetails={openDetails} />}
        contentInsetAdjustmentBehavior="never"
        contentContainerStyle={[s.body, { paddingTop: inset, paddingBottom: bottom + 24 }]}
        scrollIndicatorInsets={{ top: inset - 8 }}
        initialNumToRender={12}
        ListHeaderComponent={
          <View style={s.head}>
            <Text accessibilityRole="header" maxFontSizeMultiplier={1.6} style={[s.title, { color: c.text }]}>
              Dorks
            </Text>
            {name ? (
              <Text numberOfLines={1} style={[s.workspace, { color: c.muted }]}>
                {name}
              </Text>
            ) : null}
          </View>
        }
        ListEmptyComponent={
          dorks === undefined ? <DorkRowsSkeleton /> : <Text style={[s.empty, { color: c.muted }]}>Your dork shows up here once it starts. Sign in on the desktop app to set it up.</Text>
        }
      />
      <FloatingBar
        left={<OrgSwitcher />}
        right={
          <GlassMenu symbol="ellipsis" icon={Ellipsis} label="More">
            {showAutomations && <Button label="Automations" systemImage="clock.arrow.circlepath" onPress={() => router.push("/automations")} />}
            <Button label="Plugins" systemImage="puzzlepiece.extension" onPress={() => router.push("/customize")} />
            <Divider />
            <Button label="Settings" systemImage="gearshape" onPress={() => router.push("/settings")} />
          </GlassMenu>
        }
      />
    </View>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  body: { paddingHorizontal: 8 },
  head: { paddingHorizontal: 12, paddingTop: 4, paddingBottom: 10, gap: 2 },
  title: { fontSize: 34, lineHeight: 41, fontWeight: "700", letterSpacing: 0.4 },
  workspace: { fontSize: size.small },
  empty: { fontSize: size.ui, lineHeight: 21, paddingHorizontal: 12, paddingTop: 24 },
});

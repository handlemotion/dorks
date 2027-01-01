import { useDorks } from "@dorks/client/react";
import { useFocusEffect } from "expo-router";
import { Bell } from "@/components/icons";
import { useCallback, useMemo, useState } from "react";
import { ActivityIndicator, Linking, Platform, ScrollView, StyleSheet, Switch } from "react-native";
import { DorkFace } from "@/components/DorkFace";
import { Group, Row } from "@/components/Grouped";
import { cloud, type PushSettings } from "@/lib/cloud";
import { errorText } from "@/lib/format";
import { askForPush, pushPermission, registerPush } from "@/lib/push";
import { dorkPagesOf, faceSeedOf } from "@/lib/screenKind";
import { useColors } from "@/lib/theme";
import { useLiveActivitiesEnabled } from "@/lib/widgets";
import { useWorkspace } from "@/lib/workspaces";

type Permission = Awaited<ReturnType<typeof pushPermission>>;

/**
 * Notifications (docs/mobile.md, "Notifications"), from your account page: the switch for every device you are signed in on, and
 * each dork of this workspace on or muted. Only your dorks notify you (a reply, a question, a card to answer), never your workers.
 * When iOS has notifications off for Dorks, the page says so and opens the app's Settings.
 */
export default function NotificationsScreen() {
  const c = useColors();
  const { token } = useWorkspace();
  const dorks = useDorks();
  const pages = useMemo(() => dorkPagesOf(dorks), [dorks]);
  const [settings, setSettings] = useState<PushSettings>();
  const [permission, setPermission] = useState<Permission>();
  const [error, setError] = useState<string>();
  const [liveActivities, setLiveActivities] = useLiveActivitiesEnabled();

  useFocusEffect(
    useCallback(() => {
      let live = true;
      void pushPermission().then((p) => live && setPermission(p));
      void cloud.pushSettings(token).then(
        (next) => live && (setSettings(next), setError(undefined)),
        (e: unknown) => live && setError(errorText(e)),
      );
      return () => {
        live = false;
      };
    }, [token]),
  );

  // Optimistic: the switch moves at once; the answer replaces it, or a failure puts it back.
  const change = (set: { enabled?: boolean; muted?: Record<string, boolean> }, next: PushSettings) => {
    const before = settings;
    setSettings(next);
    cloud.setPushSettings(token, set).then(setSettings, (e: unknown) => (setSettings(before), setError(errorText(e))));
  };
  const allow = async () => {
    if (permission === "undetermined") await askForPush(token);
    else await Linking.openSettings();
    const p = await pushPermission();
    setPermission(p);
    if (p === "granted") void registerPush(token);
  };

  if (!settings && !error) return <ActivityIndicator style={s.spinner} color={c.muted} />;
  const enabled = settings?.enabled ?? true;
  const muted = new Set(settings?.muted ?? []);
  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" style={{ backgroundColor: c.background }} contentContainerStyle={s.body}>
      {permission && permission !== "granted" && (
        <Group footer={permission === "denied" ? "Notifications are off for Dorks in iOS Settings." : undefined}>
          <Row label={permission === "denied" ? "Open Settings" : "Allow notifications"} symbol="bell.badge" icon={Bell} onPress={() => void allow()} chevron />
        </Group>
      )}
      {settings && (
        <Group footer="Replies, questions, cards to answer, and finished worker tasks on every device you're signed in on. Never while you already have that chat open.">
          <Row label="Notifications" right={<Switch value={enabled} onValueChange={(on) => change({ enabled: on }, { ...settings, enabled: on })} accessibilityLabel="Notifications" />} />
        </Group>
      )}
      {Platform.OS === "ios" && (
        <Group footer="Show running sessions on your Lock Screen and Dynamic Island.">
          <Row label="Live Activities" right={<Switch value={liveActivities} onValueChange={setLiveActivities} accessibilityLabel="Live Activities" />} />
        </Group>
      )}
      {settings && enabled && pages.length > 0 && (
        <Group title="Dorks">
          {pages.map((d) => {
            const on = !muted.has(d.id);
            const toggle = (next: boolean) => change({ muted: { [d.id]: !next } }, { ...settings, muted: next ? settings.muted.filter((id) => id !== d.id) : [...settings.muted, d.id] });
            return (
              <Row
                key={d.id}
                label={d.title || "New dork"}
                lead={<DorkFace seed={faceSeedOf(d)} size={26} label="" />}
                right={<Switch value={on} onValueChange={toggle} accessibilityLabel={`Notifications from ${d.title || "this dork"}`} />}
              />
            );
          })}
        </Group>
      )}
      {error ? <Group footer={error}>{null}</Group> : null}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  body: { padding: 16, gap: 8 },
  spinner: { marginTop: 120 },
});

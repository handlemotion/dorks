import type { Dork } from "@dorks/client";
import { useDorks, useDorksClient, useUsage } from "@dorks/client/react";
import { requireOptionalNativeModule, type NativeModule } from "expo";
import * as SecureStore from "expo-secure-store";
import { useEffect, useRef, useState } from "react";
import { AppState, Platform } from "react-native";
import { isChatWorking } from "@/lib/dorkState";
import { buildFinishedActivityState, buildRunningActivityState, buildWidgetProps } from "@/widgets/snapshot";
import { buildUsageWidgetSnapshot } from "@/widgets/usageSnapshot";
import type { ActivitySessionState } from "@/widgets/types";

declare class DorksWidgetsNative extends NativeModule {
  updateSessions(snapshotJson: string): void;
  updateUsage(snapshotJson: string): void;
  areLiveActivitiesEnabled(): boolean;
  syncLiveActivity(sessionId: string, deepLink: string, stateJson: string, staleAfterSeconds: number, canStart: boolean): Promise<boolean>;
  endLiveActivity(finalStateJson: string | null, dismissAfterSeconds: number | null): Promise<void>;
}

const native = Platform.OS === "ios" ? requireOptionalNativeModule<DorksWidgetsNative>("DorksWidgets") : null;
const LIVE_ACTIVITIES_KEY = "dorks.liveActivities.enabled";
/** After 20 minutes without an app update, iOS marks the Live Activity stale so it never claims work is running forever. */
const STALE_AFTER_SECONDS = 20 * 60;
/** Keep the finished summary ("Done" / "Needs you" / "Failed") visible on the Lock Screen for 5 minutes before dismissing. */
const DISMISS_AFTER_SECONDS = 5 * 60;

let cachedEnabled: boolean | undefined;
const prefListeners = new Set<(enabled: boolean) => void>();

export async function getLiveActivitiesEnabled(): Promise<boolean> {
  if (!native) return false;
  if (cachedEnabled !== undefined) return cachedEnabled;
  try {
    const raw = await SecureStore.getItemAsync(LIVE_ACTIVITIES_KEY);
    cachedEnabled = raw !== "0";
  } catch {
    cachedEnabled = true;
  }
  return cachedEnabled;
}

export async function setLiveActivitiesEnabled(enabled: boolean): Promise<void> {
  cachedEnabled = enabled;
  for (const fn of prefListeners) fn(enabled);
  if (!native) return;
  try {
    await SecureStore.setItemAsync(LIVE_ACTIVITIES_KEY, enabled ? "1" : "0");
  } catch {
    // Preference still takes effect for this launch.
  }
  if (!enabled) await endAllLiveActivities();
}

export function useLiveActivitiesEnabled(): [boolean, (next: boolean) => void] {
  const [enabled, setEnabled] = useState<boolean>(cachedEnabled ?? true);
  useEffect(() => {
    if (!native) return;
    let live = true;
    void getLiveActivitiesEnabled().then((v) => live && setEnabled(v));
    const onChange = (v: boolean) => live && setEnabled(v);
    prefListeners.add(onChange);
    return () => {
      live = false;
      prefListeners.delete(onChange);
    };
  }, []);
  return [enabled, (next: boolean) => void setLiveActivitiesEnabled(next)];
}

async function endAllLiveActivities() {
  if (!native) return;
  try {
    await native.endLiveActivity(null, null);
  } catch {
    // Ignore when ActivityKit is unavailable.
  }
}

/** Signed out: clear the Home Screen widgets and dismiss any running Live Activity. */
export function clearWidgetsOnSignOut() {
  if (!native) return;
  try {
    native.updateSessions(JSON.stringify({ header: "Dorks", sessions: [], signedOut: true }));
    native.updateUsage(JSON.stringify({ rings: [], signedOut: true }));
  } catch {
    // Best effort on sign-out.
  }
  void endAllLiveActivities();
}

type ActivityStateRef = {
  sessionId: string | null;
  lastKey: string | undefined;
};

function updateStartedAt(dorks: readonly Dork[], startedAt: Map<string, number>, now: number) {
  const workingIds = new Set(dorks.filter((d) => !d.archived && isChatWorking(d)).map((d) => d.id));
  for (const id of workingIds) {
    if (!startedAt.has(id)) startedAt.set(id, now);
  }
  for (const id of startedAt.keys()) {
    if (!workingIds.has(id)) startedAt.delete(id);
  }
}

async function syncRunningActivity(state: ActivityStateRef, running: ActivitySessionState) {
  if (!native) return;
  const key = JSON.stringify({ ...running, startedAt: undefined });
  if (key === state.lastKey && state.sessionId === running.id) return;

  const deepLink = `dorks://chat/${encodeURIComponent(running.id)}`;
  const canStart = AppState.currentState === "active";
  try {
    const active = await native.syncLiveActivity(running.id, deepLink, JSON.stringify(running), STALE_AFTER_SECONDS, canStart);
    if (active) {
      state.sessionId = running.id;
      state.lastKey = key;
    }
  } catch {
    state.sessionId = null;
    state.lastKey = undefined;
  }
}

async function finishActivity(state: ActivityStateRef, dorks: readonly Dork[]) {
  if (!native) return;
  const trackedId = state.sessionId;
  state.sessionId = null;
  state.lastKey = undefined;
  const finished = trackedId ? buildFinishedActivityState(dorks, trackedId) : null;
  try {
    if (finished) await native.endLiveActivity(JSON.stringify(finished), DISMISS_AFTER_SECONDS);
    else await native.endLiveActivity(null, null);
  } catch {
    // Already dismissed.
  }
}

/**
 * Keeps the Home Screen Sessions & Usage widgets and Dynamic Island / Lock Screen Live Activity in sync
 * with live workspace sessions and subscription limits. Mount inside DorksProvider.
 */
export function WidgetsSync() {
  const client = useDorksClient();
  const dorks = useDorks(false);
  const usage = useUsage();
  const [liveActivitiesOn] = useLiveActivitiesEnabled();
  const lastWidgetKey = useRef<string | undefined>(undefined);
  const lastUsageKey = useRef<string | undefined>(undefined);
  const activityRef = useRef<ActivityStateRef>({ sessionId: null, lastKey: undefined });
  const startedAtRef = useRef(new Map<string, number>());
  const queueRef = useRef(Promise.resolve());

  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") void client.refreshUsage();
    });
    return () => sub.remove();
  }, [client]);

  useEffect(() => {
    if (!native || !dorks) return;
    const props = buildWidgetProps(dorks, "Dorks");
    const json = JSON.stringify(props);
    if (json === lastWidgetKey.current) return;
    lastWidgetKey.current = json;
    try {
      native.updateSessions(json);
    } catch {
      // Widget extension may not be installed in non-native previews.
    }
  }, [dorks]);

  useEffect(() => {
    if (!native || !usage) return;
    const snapshot = buildUsageWidgetSnapshot(usage);
    const json = JSON.stringify(snapshot);
    if (json === lastUsageKey.current) return;
    lastUsageKey.current = json;
    try {
      native.updateUsage(json);
    } catch {
      // Widget extension may not be installed in non-native previews.
    }
  }, [usage]);

  useEffect(() => {
    if (!native || !dorks) return;
    const sync = async () => {
      const now = Date.now();
      updateStartedAt(dorks, startedAtRef.current, now);
      if (!liveActivitiesOn) {
        activityRef.current = { sessionId: null, lastKey: undefined };
        await endAllLiveActivities();
        return;
      }
      const running = buildRunningActivityState(dorks, startedAtRef.current, now);
      if (running) await syncRunningActivity(activityRef.current, running);
      else await finishActivity(activityRef.current, dorks);
    };
    queueRef.current = queueRef.current.then(sync, sync);
  }, [dorks, liveActivitiesOn]);

  return null;
}

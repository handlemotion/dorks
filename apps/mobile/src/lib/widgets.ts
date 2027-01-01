import type { Dork } from "@dorks/client";
import { useDorks } from "@dorks/client/react";
import * as SecureStore from "expo-secure-store";
import { after, type LiveActivity } from "expo-widgets";
import { useEffect, useRef, useState } from "react";
import { AppState, Platform } from "react-native";
import { isChatWorking } from "@/lib/dorkState";
import { buildFinishedActivityState, buildRunningActivityState, buildWidgetProps } from "@/widgets/snapshot";
import { SessionLiveActivity } from "@/widgets/sessionLiveActivity";
import { SessionsWidget } from "@/widgets/sessionsWidget";
import type { ActivitySessionState } from "@/widgets/types";

const supported = Platform.OS === "ios";
const LIVE_ACTIVITIES_KEY = "dorks.liveActivities.enabled";
/** After 20 minutes without an app update, iOS marks the Live Activity stale so it never claims work is running forever. */
const STALE_AFTER_MS = 20 * 60_000;
/** Keep the finished summary ("Done" / "Needs you" / "Failed") visible on the Lock Screen for 5 minutes before dismissing. */
const DISMISS_AFTER_MS = 5 * 60_000;

let cachedEnabled: boolean | undefined;
const prefListeners = new Set<(enabled: boolean) => void>();

export async function getLiveActivitiesEnabled(): Promise<boolean> {
  if (!supported) return false;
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
  if (!supported) return;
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
    if (!supported) return;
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
  if (!supported) return;
  try {
    const instances = SessionLiveActivity.getInstances();
    await Promise.all(instances.map((a) => a.end("immediate").catch(() => {})));
  } catch {
    // Ignore when ActivityKit is unavailable.
  }
}

/** Signed out: clear the Home Screen widget and dismiss any running Live Activity. */
export function clearWidgetsOnSignOut() {
  if (!supported) return;
  try {
    SessionsWidget.updateSnapshot({ header: "Dorks", sessions: [], signedOut: true });
  } catch {
    // Best effort on sign-out.
  }
  void endAllLiveActivities();
}

type TrackedActivity = {
  instance: LiveActivity<ActivitySessionState>;
  sessionId: string;
};

type ActivityStateRef = {
  active: TrackedActivity | null;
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

async function reattachExisting(sessionId: string): Promise<TrackedActivity | null> {
  try {
    const existing = SessionLiveActivity.getInstances();
    if (!existing.length) return null;
    const [keep, ...extras] = existing;
    if (extras.length) await Promise.all(extras.map((a) => a.end("immediate").catch(() => {})));
    return { instance: keep!, sessionId };
  } catch {
    return null;
  }
}

async function syncRunningActivity(state: ActivityStateRef, running: ActivitySessionState, now: number) {
  const key = JSON.stringify({ ...running, startedAt: undefined });
  const staleDate = new Date(now + STALE_AFTER_MS);
  const url = `dorks://chat/${encodeURIComponent(running.id)}`;

  state.active ??= await reattachExisting(running.id);

  if (state.active && state.active.sessionId !== running.id && AppState.currentState === "active") {
    await state.active.instance.end("immediate").catch(() => {});
    state.active = null;
    state.lastKey = undefined;
  }

  if (!state.active) {
    if (AppState.currentState !== "active") return;
    try {
      const instance = SessionLiveActivity.start(running, url, staleDate);
      state.active = { instance, sessionId: running.id };
      state.lastKey = key;
    } catch {
      // Live Activities disabled by user in iOS Settings or unsupported on device.
    }
    return;
  }

  if (key === state.lastKey) return;
  state.lastKey = key;
  try {
    await state.active.instance.update(running, staleDate);
  } catch {
    state.active = null;
    state.lastKey = undefined;
  }
}

async function finishActivity(state: ActivityStateRef, dorks: readonly Dork[], now: number) {
  const current = state.active;
  state.active = null;
  state.lastKey = undefined;
  if (!current) {
    await endAllLiveActivities();
    return;
  }
  const finished = buildFinishedActivityState(dorks, current.sessionId);
  try {
    if (finished) await current.instance.end(after(new Date(now + DISMISS_AFTER_MS)), finished, new Date(now));
    else await current.instance.end("immediate");
  } catch {
    // Already dismissed.
  }
}

/**
 * Keeps the Home Screen Sessions widget and Dynamic Island / Lock Screen Live Activity in sync
 * with live workspace sessions. Mount inside DorksProvider.
 */
export function WidgetsSync() {
  const dorks = useDorks(false);
  const [liveActivitiesOn] = useLiveActivitiesEnabled();
  const lastWidgetKey = useRef<string | undefined>(undefined);
  const activityRef = useRef<ActivityStateRef>({ active: null, lastKey: undefined });
  const startedAtRef = useRef(new Map<string, number>());
  const queueRef = useRef(Promise.resolve());

  useEffect(() => {
    if (!supported || !dorks) return;
    const props = buildWidgetProps(dorks, "Dorks");
    const key = JSON.stringify(props);
    if (key === lastWidgetKey.current) return;
    lastWidgetKey.current = key;
    try {
      SessionsWidget.updateSnapshot(props);
    } catch {
      // Widget extension may not be installed in non-native previews.
    }
  }, [dorks]);

  useEffect(() => {
    if (!supported || !dorks) return;
    const sync = async () => {
      const now = Date.now();
      updateStartedAt(dorks, startedAtRef.current, now);
      if (!liveActivitiesOn) {
        activityRef.current = { active: null, lastKey: undefined };
        await endAllLiveActivities();
        return;
      }
      const running = buildRunningActivityState(dorks, startedAtRef.current, now);
      if (running) await syncRunningActivity(activityRef.current, running, now);
      else await finishActivity(activityRef.current, dorks, now);
    };
    queueRef.current = queueRef.current.then(sync, sync);
  }, [dorks, liveActivitiesOn]);

  return null;
}

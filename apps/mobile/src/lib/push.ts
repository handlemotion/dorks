import Constants from "expo-constants";
import { uuid } from "expo";
import * as Notifications from "expo-notifications";
import { useRouter } from "expo-router";
import * as SecureStore from "expo-secure-store";
import { useEffect, useRef } from "react";
import { AppState, Platform } from "react-native";
import { authClient } from "./auth";
import { cloud } from "./cloud";

/**
 * Push notifications (docs/mobile.md, "Notifications"): Dorks Cloud pushes a dork's turns to its owner (its reply, a question, a card
 * such as Ready to merge), never a worker's. The app asks for permission once a dork has replied while you watch, not at launch;
 * registers this install's Expo push token with the Worker whenever it is allowed (and again when the token changes); forgets it on
 * sign-out; and says which dork's page is on screen, so a turn you are watching is not pushed.
 */

const DEVICE_KEY = "dorks.push.device";
let device: Promise<string> | undefined;
/** This install's id for the Worker, kept in the keychain: a token moves with it between accounts. */
export const pushDeviceId = () =>
  (device ??= SecureStore.getItemAsync(DEVICE_KEY).then(async (stored) => {
    if (stored) return stored;
    const id = uuid.v4();
    await SecureStore.setItemAsync(DEVICE_KEY, id);
    return id;
  }));

const supported = Platform.OS === "ios";
const projectId = (): string | undefined => Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId;

// A notification that arrives while the app is open still shows as a banner: the Worker sends none for the dork you are looking at.
if (supported)
  Notifications.setNotificationHandler({
    handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
  });

/** Whether the system lets the app notify: "granted", "denied", or "undetermined" (never asked). */
export async function pushPermission(): Promise<"granted" | "denied" | "undetermined"> {
  if (!supported) return "denied";
  const p = await Notifications.getPermissionsAsync();
  return p.granted ? "granted" : p.canAskAgain && p.status === "undetermined" ? "undetermined" : "denied";
}

type Registered = { sessionToken: string; expoToken: string };
let registered: Registered | undefined;
let lastDeviceToken: string | undefined;
let registering: Promise<void> | undefined;

/** Registers this install's token with the Worker when notifications are allowed. Best effort: a failure waits for the next launch. */
export function registerPush(token: string, opts: string | { pushToken?: string; devicePushToken?: Notifications.DevicePushToken } = {}) {
  if (!supported) return Promise.resolve();
  if (registering) return registering;
  const o = typeof opts === "string" ? { pushToken: opts } : opts;
  const run = (async () => {
    if ((await pushPermission()) !== "granted") {
      registered = undefined;
      return;
    }
    if (!o.pushToken && !o.devicePushToken && registered?.sessionToken === token) return;
    try {
      const data =
        o.pushToken ??
        (
          await Notifications.getExpoPushTokenAsync({
            projectId: projectId(),
            ...(o.devicePushToken ? { devicePushToken: o.devicePushToken } : {}),
          })
        ).data;
      if (registered?.sessionToken === token && registered.expoToken === data) return;
      await cloud.registerPush(token, await pushDeviceId(), data);
      registered = { sessionToken: token, expoToken: data };
    } catch (e) {
      console.warn("push: could not register", e instanceof Error ? e.message : e);
    }
  })();
  registering = run;
  return run.finally(() => {
    if (registering === run) registering = undefined;
  });
}

/** Asks for permission the first time only (iOS shows its prompt once); registers when allowed. */
export async function askForPush(token: string) {
  if ((await pushPermission()) !== "undetermined") return;
  const answer = await Notifications.requestPermissionsAsync({ ios: { allowAlert: true, allowSound: true, allowBadge: false } });
  if (answer.granted) await registerPush(token);
}

/** Sign out: this install stops getting pushes first (while the session still works), then the session ends. */
export async function signOut(token: string | undefined) {
  registered = undefined;
  lastDeviceToken = undefined;
  if (token && supported) await cloud.unregisterPush(token, await pushDeviceId()).catch(() => {});
  await authClient.signOut();
}

/** Registers at sign-in and each time the app comes to the front (permission may have changed in Settings), and on a new token. */
export function usePushRegistration(token: string) {
  useEffect(() => {
    if (!supported) return;
    void registerPush(token);
    const active = AppState.addEventListener("change", (s) => s === "active" && void registerPush(token));
    const changed = Notifications.addPushTokenListener((next) => {
      const raw = typeof next?.data === "string" ? next.data : undefined;
      if (raw && raw === lastDeviceToken) return;
      if (raw) lastDeviceToken = raw;
      // Calling getExpoPushTokenAsync() without devicePushToken calls getDevicePushTokenAsync() -> registerForRemoteNotifications(),
      // which re-invokes this listener on iOS. Ignore the echo while a registration is in flight, and pass `next` directly on real rotations.
      if (registering) return;
      void registerPush(token, { devicePushToken: next });
    });
    return () => {
      active.remove();
      changed.remove();
    };
  }, [token]);
}

// The dork a tapped notification asked for, until Home takes it: a notification from another workspace switches to it first, which
// rebuilds the navigation, so Home picks the dork up when it mounts; in this workspace, Home hears it at once.
let pending: { orgId: string; dorkId: string } | undefined;
const listeners = new Set<() => void>();
/** The dork a notification asked for in this workspace, once. */
export function takePendingDork(orgId: string | undefined) {
  if (!pending || pending.orgId !== orgId) return undefined;
  const { dorkId } = pending;
  pending = undefined;
  return dorkId;
}
/** Calls `then` when a notification asks for a dork (Home takes it with takePendingDork). */
export function onPendingDork(then: () => void) {
  listeners.add(then);
  return () => void listeners.delete(then);
}

/** A tapped notification opens its dork's page, switching workspace first when it is another's. */
export function usePushOpen(orgId: string | undefined, select: (orgId: string) => void) {
  const router = useRouter();
  const current = useRef(orgId);
  current.current = orgId;
  useEffect(() => {
    if (!supported) return;
    const open = (response: Notifications.NotificationResponse | null) => {
      const data = response?.notification.request.content.data as { orgId?: unknown; dorkId?: unknown } | undefined;
      if (typeof data?.dorkId !== "string" || typeof data.orgId !== "string") return;
      Notifications.clearLastNotificationResponse();
      pending = { orgId: data.orgId, dorkId: data.dorkId };
      if (data.orgId !== current.current) return select(data.orgId);
      // Back to the pager (a worker's chat or a page may be open over it), which goes to the dork.
      if (router.canDismiss()) router.dismissAll();
      for (const then of listeners) then();
    };
    open(Notifications.getLastNotificationResponse());
    const sub = Notifications.addNotificationResponseReceivedListener(open);
    return () => sub.remove();
  }, [router, select]);
}

/**
 * Tells Dorks Cloud which dork's page is on screen while the app is in front (every 20 s, as the desktop does), and that it left
 * when the page changes or the app goes to the background, so a turn you are watching is not pushed to you.
 */
export function useViewingDork(dorkId: string | undefined, viewing: (id: string, on: boolean) => Promise<unknown>) {
  useEffect(() => {
    if (!dorkId) return;
    let shown = false;
    const say = (on: boolean) => {
      shown = on;
      void viewing(dorkId, on).catch(() => {});
    };
    const check = () => {
      const now = AppState.currentState === "active";
      if (now || shown) say(now);
    };
    check();
    const timer = setInterval(() => shown && say(true), VIEWING_HEARTBEAT_MS);
    const sub = AppState.addEventListener("change", check);
    return () => {
      clearInterval(timer);
      sub.remove();
      if (shown) say(false);
    };
  }, [dorkId, viewing]);
}

/** How often the page on screen says so again; Dorks Cloud forgets it after 45 s (apps/cloud src/runtime/push.ts). */
const VIEWING_HEARTBEAT_MS = 20_000;

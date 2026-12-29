import { useRouter } from "expo-router";
import { useEffect, useRef, useSyncExternalStore } from "react";

export type SheetKey = "model" | "workspace" | "prs" | "ship" | "prDetail" | "buildDetail" | "pluginDetail" | "pluginForm" | "skillInstall" | "automationDetail" | "automationForm";
export type SheetPath =
  | "/sheet/model"
  | "/sheet/workspace"
  | "/sheet/prs"
  | "/sheet/ship"
  | "/sheet/pr-detail"
  | "/sheet/build-detail"
  | "/sheet/plugin-detail"
  | "/sheet/plugin-form"
  | "/sheet/skill-install"
  | "/sheet/automation-detail"
  | "/sheet/automation-form";

const store = new Map<SheetKey, unknown>();
const listeners = new Map<SheetKey, Set<() => void>>();
const mounted = new Map<SheetKey, boolean>();
const dismissers = new Map<SheetKey, () => void>();
let lastDismissAt = 0;

function notify(key: SheetKey) {
  const set = listeners.get(key);
  if (!set) return;
  for (const fn of set) fn();
}

export function setSheetProps<T>(key: SheetKey, props: T) {
  store.set(key, props);
  notify(key);
}

export function useSheetProps<T>(key: SheetKey): T | undefined {
  return useSyncExternalStore(
    (cb) => {
      let set = listeners.get(key);
      if (!set) {
        set = new Set();
        listeners.set(key, set);
      }
      set.add(cb);
      return () => {
        set.delete(cb);
      };
    },
    () => store.get(key) as T | undefined,
  );
}

/**
 * Registers a native sheet route while mounted so parent `visible={false}` triggers `router.back()`
 * and native swipe-to-dismiss notifies the parent's `onClose`.
 */
export function useSheetRouteLifecycle(key: SheetKey, onClose?: () => void) {
  const router = useRouter();
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    mounted.set(key, true);
    dismissers.set(key, () => {
      if (mounted.get(key)) {
        mounted.set(key, false);
        lastDismissAt = Date.now();
        if (router.canGoBack()) router.back();
      }
    });
    return () => {
      const wasMounted = mounted.get(key);
      mounted.set(key, false);
      dismissers.delete(key);
      if (wasMounted) {
        lastDismissAt = Date.now();
        closeRef.current?.();
      }
    };
  }, [key, router]);

  return () => {
    if (mounted.get(key)) {
      mounted.set(key, false);
      lastDismissAt = Date.now();
      if (router.canGoBack()) router.back();
      closeRef.current?.();
    }
  };
}

/**
 * Drop-in bridge for presenting a real native iOS sheet (`UISheetPresentationController`)
 * from a declarative `visible` prop. Defers presentation briefly when another sheet just started
 * dismissing so UIKit never drops a back-to-back modal transition.
 */
export function useNativeSheet<T>(key: SheetKey, path: SheetPath, visible: boolean, props: T) {
  const router = useRouter();
  const prevVisible = useRef(false);
  const pendingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (visible) setSheetProps(key, props);
  });

  useEffect(() => {
    if (pendingTimer.current) {
      clearTimeout(pendingTimer.current);
      pendingTimer.current = null;
    }
    if (visible && !prevVisible.current) {
      setSheetProps(key, props);
      const open = () => {
        if (!mounted.get(key)) router.push(path);
      };
      const sinceDismiss = Date.now() - lastDismissAt;
      if (sinceDismiss < 360) {
        pendingTimer.current = setTimeout(open, 360 - sinceDismiss);
      } else {
        open();
      }
    } else if (!visible && prevVisible.current) {
      dismissers.get(key)?.();
    }
    prevVisible.current = visible;
    return () => {
      if (pendingTimer.current) {
        clearTimeout(pendingTimer.current);
        pendingTimer.current = null;
      }
    };
  }, [visible, key, path, router]);
}

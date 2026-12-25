import { useRouter } from "expo-router";
import { useEffect, useRef, useSyncExternalStore } from "react";

type SheetKey = "model" | "workspace" | "prs";

const store = new Map<SheetKey, unknown>();
const listeners = new Map<SheetKey, Set<() => void>>();
const mounted = new Map<SheetKey, boolean>();
const dismissers = new Map<SheetKey, () => void>();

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
 * Registers a native `formSheet` route while mounted so parent `visible={false}` triggers `router.back()`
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
        router.back();
      }
    });
    return () => {
      const wasMounted = mounted.get(key);
      mounted.set(key, false);
      dismissers.delete(key);
      if (wasMounted) closeRef.current?.();
    };
  }, [key, router]);

  return () => {
    if (mounted.get(key)) {
      mounted.set(key, false);
      router.back();
      closeRef.current?.();
    }
  };
}

/**
 * Drop-in bridge for presenting a real native iOS `formSheet` (`UISheetPresentationController`)
 * from a declarative `visible` prop.
 */
export function useNativeSheet<T>(key: SheetKey, path: "/sheet/model" | "/sheet/workspace" | "/sheet/prs", visible: boolean, props: T) {
  const router = useRouter();
  const prevVisible = useRef(false);

  // Keep live props synced into the mounted native sheet route.
  useEffect(() => {
    if (visible) setSheetProps(key, props);
  });

  useEffect(() => {
    if (visible && !prevVisible.current) {
      setSheetProps(key, props);
      if (!mounted.get(key)) router.push(path);
    } else if (!visible && prevVisible.current) {
      dismissers.get(key)?.();
    }
    prevVisible.current = visible;
  }, [visible, key, path, router]);
}

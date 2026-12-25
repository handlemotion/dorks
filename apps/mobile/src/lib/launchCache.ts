import { Directory, File, Paths } from "expo-file-system";

/**
 * The last workspaces and chat list each account saw, kept in the app's cache directory so a launch draws them at once and the
 * network only refreshes them. Every read is checked by its caller; a missing or unreadable file is simply no cache.
 */
const root = () => new Directory(Paths.cache, "launch");
const fileOf = (userId: string, name: string) => new File(root(), encodeURIComponent(userId), `${encodeURIComponent(name)}.json`);

export function readLaunchCache(userId: string, name: string): unknown {
  try {
    const file = fileOf(userId, name);
    return file.exists ? JSON.parse(file.textSync()) : undefined;
  } catch {
    return undefined;
  }
}

export function writeLaunchCache(userId: string, name: string, value: unknown) {
  try {
    const file = fileOf(userId, name);
    if (!file.exists) file.create({ intermediates: true });
    void file.write(JSON.stringify(value)).catch(() => {});
  } catch {
    // A cache that cannot be written is only a slower next launch.
  }
}

export function dropLaunchCache(userId: string, name: string) {
  try {
    const file = fileOf(userId, name);
    if (file.exists) file.delete();
  } catch {
    // Already gone.
  }
}

const clearListeners = new Set<() => void>();

export function onLaunchCacheClear(fn: () => void) {
  clearListeners.add(fn);
  return () => clearListeners.delete(fn);
}

/** Signed out: nothing of the account stays on the device. */
export function clearLaunchCache() {
  for (const fn of clearListeners) fn();
  try {
    const dir = root();
    if (dir.exists) dir.delete();
  } catch {
    // Nothing to clear.
  }
}

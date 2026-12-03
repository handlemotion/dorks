// A service runs in its own process group (spawned `detached`), so a stop reaches its children too (pnpm -> vite -> esbuild): the shell
// may exit on SIGTERM while a child that ignores it keeps the port. Used by services.ts and the candidate service (verification-service.ts).

/** Any process of the group is still alive (its leader may be gone). */
export function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Signals the whole group, or the leader alone when it has none. */
export function signalGroup(pid: number, signal: NodeJS.Signals) {
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      /* already gone */
    }
  }
}

async function until(gone: () => boolean, ms: number) {
  for (const end = Date.now() + ms; Date.now() < end && !gone();) await new Promise((r) => setTimeout(r, 50));
}

/** Stops the group and waits until none of it is left: SIGTERM, 5 s, then SIGKILL and 2 s more. */
export async function stopGroup(pid: number) {
  if (!groupAlive(pid)) return;
  signalGroup(pid, "SIGTERM");
  await until(() => !groupAlive(pid), 5_000);
  if (groupAlive(pid)) signalGroup(pid, "SIGKILL");
  await until(() => !groupAlive(pid), 2_000);
}

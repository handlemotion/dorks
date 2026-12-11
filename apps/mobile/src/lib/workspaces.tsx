import { createClient, type CloudOrg, type DorksClient } from "@dorks/client";
import { decodeCloudOrgs } from "@dorks/shared";
import { DorksProvider } from "@dorks/client/react";
import { uuid } from "expo";
import { fetch as expoFetch } from "expo/fetch";
import * as SecureStore from "expo-secure-store";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AppState } from "react-native";
import { authClient } from "./auth";
import { cloud, CloudError } from "./cloud";
import { errorText } from "./format";
import { readLaunchCache, writeLaunchCache } from "./launchCache";
import { activeWorkspace, workspaceName, workspaceTarget } from "./workspace";

type Choice = { orgId?: string };
const CHOICE = "workspace";
/** A stored choice, or undefined when it is not one. */
const choiceOf = (value: unknown): Choice | undefined =>
  value && typeof value === "object" ? { orgId: typeof (value as Choice).orgId === "string" ? (value as Choice).orgId : undefined } : undefined;
type User = { id: string; name: string; email: string; image?: string | null };

interface WorkspaceState {
  token: string;
  user: User;
  orgs: CloudOrg[] | undefined;
  org: CloudOrg | undefined;
  name: string | undefined;
  target: ReturnType<typeof workspaceTarget>;
  error: string | undefined;
  select: (orgId: string) => void;
  refresh: () => Promise<void>;
}

const Ctx = createContext<WorkspaceState | null>(null);

export function useWorkspace() {
  const state = useContext(Ctx);
  if (!state) throw new Error("Missing WorkspacesProvider");
  return state;
}

export function WorkspacesProvider({ token, user, children }: { token: string; user: User; children: ReactNode }) {
  const key = `dorks.workspace.${user.id}`;
  // The last list this account saw draws the app at once; the request below replaces it.
  const [orgs, setOrgs] = useState<CloudOrg[] | undefined>(() => {
    const cached = readLaunchCache(user.id, "orgs");
    return Array.isArray(cached) && cached.length ? decodeCloudOrgs(cached) : undefined;
  });
  const [error, setError] = useState<string>();
  // The workspace picked last, from the launch cache: the launch screen does not wait on a keychain read for it. The keychain is read
  // only when the cache has none (the first launch after this update, or after a sign-out cleared the cache).
  const [choice, setChoice] = useState<Choice | undefined>(() => choiceOf(readLaunchCache(user.id, CHOICE)));
  const request = useRef<Promise<void> | null>(null);
  const cachedChoice = useRef(choice !== undefined);

  useEffect(() => {
    if (cachedChoice.current) return;
    let live = true;
    void SecureStore.getItemAsync(key)
      .then((stored) => {
        const next = (stored && choiceOf(JSON.parse(stored))) || {};
        writeLaunchCache(user.id, CHOICE, next);
        if (live) setChoice(next);
      })
      .catch(() => live && setChoice({}));
    return () => {
      live = false;
    };
  }, [key, user.id]);

  const refresh = useCallback(() => {
    request.current ??= (async () => {
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), 15_000);
      try {
        const next = await cloud.orgs(token, abort.signal);
        setOrgs(next);
        setError(undefined);
        writeLaunchCache(user.id, "orgs", next);
      } catch (e) {
        if (e instanceof CloudError && e.status === 401) {
          setOrgs([]);
          setError("Your session expired. Sign in again.");
          void authClient.signOut();
        } else setError(errorText(e));
      } finally {
        clearTimeout(timer);
        request.current = null;
      }
    })();
    return request.current;
  }, [token, user.id]);

  useEffect(() => {
    void refresh();
    const sub = AppState.addEventListener("change", (s) => s === "active" && void refresh());
    const timer = setInterval(() => AppState.currentState === "active" && void refresh(), 30_000);
    return () => {
      sub.remove();
      clearInterval(timer);
    };
  }, [refresh]);

  const select = useCallback(
    (orgId: string) => {
      const next = { orgId };
      setChoice(next);
      writeLaunchCache(user.id, CHOICE, next);
      void SecureStore.setItemAsync(key, JSON.stringify(next)).catch(() => {});
    },
    [key, user.id],
  );

  const ready = choice === undefined ? undefined : orgs;
  const org = ready && activeWorkspace(ready, choice?.orgId);
  const target = org && workspaceTarget(org);
  return <Ctx.Provider value={{ token, user, orgs: ready, org, name: org && workspaceName(org, user), target, error, select, refresh }}>{children}</Ctx.Provider>;
}

export function WorkspaceClientProvider({ children }: { children: ReactNode }) {
  const { org, target, token, user } = useWorkspace();
  const baseUrl = target?.baseUrl;
  const realtimeUrl = target?.cloud.realtimeUrl;
  const orgId = org?.id;
  const client = useMemo(() => {
    if (!baseUrl) return null;
    const next = createClient({
      baseUrl,
      token,
      clientId: uuid.v4(),
      fetch: expoFetch as unknown as typeof fetch,
      ...(realtimeUrl ? { cloud: { realtimeUrl } } : {}),
    });
    if (orgId) seedLaunchLists(next, user.id, orgId);
    return next;
  }, [baseUrl, realtimeUrl, token, user.id, orgId]);
  useSaveLaunchLists(client, user.id, orgId);

  useEffect(() => {
    if (!client || !realtimeUrl) return;
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") client.reconnect();
    });
    return () => sub.remove();
  }, [client, realtimeUrl]);

  return client ? (
    <DorksProvider key={`${org?.id}:${baseUrl}`} client={client}>
      {children}
    </DorksProvider>
  ) : (
    children
  );
}

/** What home draws first, per workspace: its chats and the builds that group them. */
const LAUNCH_LISTS = [
  ["dorks", (client: DorksClient) => client.dorks(false)],
  ["builds", (client: DorksClient) => client.builds()],
] as const;

/** Shows the last launch's lists until the first read lands (`Query.seed`). */
function seedLaunchLists(client: DorksClient, userId: string, orgId: string) {
  for (const [name, query] of LAUNCH_LISTS) {
    const cached = readLaunchCache(userId, `${name}.${orgId}`);
    if (Array.isArray(cached)) (query(client).seed as (data: unknown) => void)(cached);
  }
}

/** Keeps the lists for the next launch: one write a few seconds after they settle, as they change on every live update while a chat works. */
function useSaveLaunchLists(client: DorksClient | null, userId: string, orgId: string | undefined) {
  useEffect(() => {
    if (!client || !orgId) return;
    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    const stops = LAUNCH_LISTS.map(([name, query]) => {
      const q = query(client);
      return q.subscribe(() => {
        const { status, data, seeded } = q.getSnapshot();
        if (status !== "ready" || seeded) return;
        clearTimeout(timers.get(name));
        timers.set(
          name,
          setTimeout(() => writeLaunchCache(userId, `${name}.${orgId}`, data), 3000),
        );
      });
    });
    return () => {
      for (const stop of stops) stop();
      for (const timer of timers.values()) clearTimeout(timer);
    };
  }, [client, userId, orgId]);
}

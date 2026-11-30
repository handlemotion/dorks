import { createClient, type CloudOrg } from "@dorks/client";
import { DorksProvider } from "@dorks/client/react";
import { uuid } from "expo";
import { fetch as expoFetch } from "expo/fetch";
import * as SecureStore from "expo-secure-store";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AppState } from "react-native";
import { authClient } from "./auth";
import { cloud, CloudError } from "./cloud";
import { errorText } from "./format";
import { activeWorkspace, workspaceName, workspaceTarget } from "./workspace";

type Choice = { orgId?: string; macId?: string };
type User = { id: string; name: string; email: string };

interface WorkspaceState {
  token: string;
  user: User;
  orgs: CloudOrg[] | undefined;
  org: CloudOrg | undefined;
  name: string | undefined;
  target: ReturnType<typeof workspaceTarget>;
  error: string | undefined;
  select: (orgId: string, macId?: string) => void;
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
  const [orgs, setOrgs] = useState<CloudOrg[]>();
  const [error, setError] = useState<string>();
  const [choice, setChoice] = useState<Choice>();
  const request = useRef<Promise<void> | null>(null);

  useEffect(() => {
    let live = true;
    void SecureStore.getItemAsync(key)
      .then((stored) => {
        if (live) setChoice(stored ? (JSON.parse(stored) as Choice) : {});
      })
      .catch(() => live && setChoice({}));
    return () => {
      live = false;
    };
  }, [key]);

  const refresh = useCallback(() => {
    request.current ??= (async () => {
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), 15_000);
      try {
        setOrgs(await cloud.orgs(token, abort.signal));
        setError(undefined);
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
  }, [token]);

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
    (orgId: string, macId?: string) => {
      const next = { orgId, macId };
      setChoice(next);
      void SecureStore.setItemAsync(key, JSON.stringify(next)).catch(() => {});
    },
    [key],
  );

  const ready = choice === undefined ? undefined : orgs;
  const org = ready && activeWorkspace(ready, choice?.orgId);
  const target = org && workspaceTarget(org, choice?.orgId === org.id ? choice.macId : undefined);
  return <Ctx.Provider value={{ token, user, orgs: ready, org, name: org && workspaceName(org, user), target, error, select, refresh }}>{children}</Ctx.Provider>;
}

export function WorkspaceClientProvider({ children }: { children: ReactNode }) {
  const { org, target, token } = useWorkspace();
  const baseUrl = target?.baseUrl;
  const realtimeUrl = target?.kind === "cloud" ? target.cloud.realtimeUrl : undefined;
  const presence = target?.kind === "cloud" && target.cloud.presence;
  const client = useMemo(
    () =>
      baseUrl
        ? createClient({
            baseUrl,
            token,
            clientId: uuid.v4(),
            fetch: expoFetch as unknown as typeof fetch,
            ...(realtimeUrl ? { cloud: { realtimeUrl, presence }, olderPageSize: 400 } : {}),
          })
        : null,
    [baseUrl, realtimeUrl, presence, token],
  );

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

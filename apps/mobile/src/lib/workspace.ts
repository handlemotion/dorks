import { personalWorkspaceName, type CloudOrg } from "@dorks/client";
import { CLOUD_URL } from "./config";

export const workspaceName = (org: CloudOrg, user: { name: string; email: string }) => (org.personal && personalWorkspaceName(user)) || org.name;

export const orgBaseUrl = (id: string) => `${CLOUD_URL}/v1/orgs/${encodeURIComponent(id)}`;
export function workspaceTarget(org: CloudOrg) {
  if (org.cloudAvailable === false) return undefined;
  return {
    baseUrl: orgBaseUrl(org.id),
    cloud: { realtimeUrl: `${CLOUD_URL}/v1/realtime/orgs/${encodeURIComponent(org.id)}`, presence: !org.personal && org.plan === "teams" },
  };
}

export function activeWorkspace(orgs: CloudOrg[], picked?: string) {
  return (
    orgs.find((o) => o.id === picked) ??
    orgs.find((o) => o.active && workspaceTarget(o)) ??
    orgs.find((o) => o.personal && workspaceTarget(o)) ??
    orgs.find((o) => workspaceTarget(o)) ??
    orgs.find((o) => o.personal) ??
    orgs[0]
  );
}

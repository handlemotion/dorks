import { personalWorkspaceName, type CloudOrg } from "@dorks/client";
import { CLOUD_URL } from "./config";

export const workspaceName = (org: CloudOrg, user: { name: string; email: string }) => (org.personal && personalWorkspaceName(user)) || org.name;

export const orgBaseUrl = (id: string) => `${CLOUD_URL}/v1/orgs/${encodeURIComponent(id)}`;
export const macBaseUrl = (id: string) => `${CLOUD_URL}/v1/macs/${encodeURIComponent(id)}`;

export const CLOUD_WORKSPACE = "~cloud";

export function workspaceTarget(org: CloudOrg, macId?: string) {
  const hosted = org.servers.find((s) => s.kind === "hosted");
  const mac = org.servers.find((s) => s.id === macId && s.kind === "mac");
  if (mac && org.cloudAvailable) return { kind: "mac" as const, baseUrl: macBaseUrl(mac.id) };
  if (hosted && macId !== CLOUD_WORKSPACE) return { kind: "hosted" as const, baseUrl: macBaseUrl(hosted.id) };
  const legacyCloud = org.cloudAvailable === undefined && org.plan === "teams" && (org.runtime ? org.runtime === "cloud" : !org.personal && !org.servers.some((s) => s.kind === "mac"));
  if (org.cloudAvailable || legacyCloud) {
    return {
      kind: "cloud" as const,
      baseUrl: orgBaseUrl(org.id),
      cloud: { realtimeUrl: `${CLOUD_URL}/v1/realtime/orgs/${encodeURIComponent(org.id)}`, presence: !org.personal && org.plan === "teams" },
      olderPageSize: 400,
    };
  }
  if (mac) return { kind: "mac" as const, baseUrl: macBaseUrl(mac.id) };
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

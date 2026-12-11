import type { CloudEntitlements } from "@dorks/client";
import { decodeCloudOrgs } from "@dorks/shared";
import { CLOUD_URL } from "./config";

export class CloudError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(token: string, method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${CLOUD_URL}${path}`, {
      method,
      signal,
      headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error("Cannot reach Dorks Cloud. Check your connection.");
  }
  const json = (await res.json().catch(() => null)) as { error?: { message?: string }; message?: string } | null;
  if (!res.ok || json === null) throw new CloudError(res.status, json?.error?.message ?? json?.message ?? `Request failed (${res.status}).`);
  return json as T;
}

/** The member's push switch (every device) and the dorks they muted. */
export type PushSettings = { enabled: boolean; muted: string[] };

/** Account routes. Workspace API and live traffic go through @dorks/client. */
export const cloud = {
  orgs: async (token: string, signal?: AbortSignal) => decodeCloudOrgs(await call<unknown>(token, "GET", "/v1/orgs", undefined, signal)),
  invitations: (token: string) => call<{ id: string; organizationName: string; status: string; expiresAt: string }[]>(token, "GET", "/api/auth/organization/list-user-invitations"),
  /** What the workspace's plan allows and how it is billed: the plan, its trial, renewal and members (`GET /v1/orgs/:id/entitlements`). */
  entitlements: (token: string, orgId: string) => call<CloudEntitlements>(token, "GET", `/v1/orgs/${encodeURIComponent(orgId)}/entitlements`),
  /** Push notifications (docs/mobile.md, "Notifications"): this install's Expo token, and the member's switch and muted dorks. */
  registerPush: (token: string, deviceId: string, pushToken: string) => call<object>(token, "PUT", `/v1/push/devices/${encodeURIComponent(deviceId)}`, { token: pushToken, platform: "ios" }),
  unregisterPush: (token: string, deviceId: string) => call<object>(token, "DELETE", `/v1/push/devices/${encodeURIComponent(deviceId)}`),
  pushSettings: (token: string) => call<PushSettings>(token, "GET", "/v1/push/settings"),
  setPushSettings: (token: string, set: { enabled?: boolean; muted?: Record<string, boolean> }) => call<PushSettings>(token, "PATCH", "/v1/push/settings", set),
  accept: (token: string, invitationId: string) => call<{ member: { organizationId: string } }>(token, "POST", "/api/auth/organization/accept-invitation", { invitationId }),
};

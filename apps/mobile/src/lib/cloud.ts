import type { CloudOrg, CloudServer } from "@dorks/client";
import { CLOUD_URL, LEGACY_CLOUD_URL } from "./config";

type OrgResponse = Omit<CloudOrg, "servers"> & { servers?: (Omit<CloudServer, "id"> & { id?: string; macId?: string })[] };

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

/** Account routes. Workspace API and live traffic go through @dorks/client. */
export const cloud = {
  orgs: async (token: string, signal?: AbortSignal): Promise<CloudOrg[]> => {
    const orgs = await call<OrgResponse[]>(token, "GET", "/v1/orgs", undefined, signal);
    return orgs.map((org) => ({
      ...org,
      servers: (org.servers ?? []).flatMap(({ id, macId, ...server }) => {
        const key = macId ?? id;
        return key ? [{ ...server, id: key }] : [];
      }),
    }));
  },
  unpair: (token: string, id: string) => call<object>(token, "DELETE", `/v1/macs/${encodeURIComponent(id)}`),
  claim: (token: string, code: string, orgId?: string) => call<{ macId: string; name: string; orgId: string }>(token, "POST", "/v1/pair/claim", { code, orgId }),
  invitations: (token: string) => call<{ id: string; organizationName: string; status: string; expiresAt: string }[]>(token, "GET", "/api/auth/organization/list-user-invitations"),
  accept: (token: string, invitationId: string) => call<{ membership: { organizationId: string } }>(token, "POST", "/api/auth/organization/accept-invitation", { invitationId }),
};

/** `ABCD-2345`, `abcd2345` -> `ABCD2345`. */
export const normalizeCode = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** The code in a pairing QR code (`dorks://pair?code=ABCD2345&cloud=<origin>`), or null for anything else. */
export function parsePairUrl(data: string): { code: string; cloud: string | null } | null {
  const m = /^dorks:\/\/pair\?(.*)$/.exec(data.trim());
  if (!m) return null;
  const params = new URLSearchParams(m[1]);
  const code = normalizeCode(params.get("code") ?? "");
  return code ? { code, cloud: params.get("cloud") } : null;
}

/** Whether a pairing code was made by the relay this app talks to (a QR code from another one cannot be claimed here). */
export const sameCloud = (cloudUrl: string | null) => {
  const url = cloudUrl?.replace(/\/+$/, "");
  return !url || url === CLOUD_URL || (url === LEGACY_CLOUD_URL && CLOUD_URL === "https://api.dorks.build");
};

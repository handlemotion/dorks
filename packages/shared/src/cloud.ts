import { planOf, type PlanId } from "./plans.ts";

export interface CloudUser {
  id: string;
  name: string;
  email: string;
  image: string | null;
}

/** The companion's Dorks Cloud account (`GET /api/cloud`). */
export interface CloudStatus {
  cloudUrl: string | null;
  user: CloudUser | null;
}

export interface CloudServer {
  id: string;
  name: string;
  kind: "mac" | "hosted";
  online: boolean;
  lastSeenAt: number | null;
}

export interface CloudOrg {
  id: string;
  name: string;
  slug: string | null;
  logo: string | null;
  personal: boolean;
  plan: PlanId | null;
  role: string | null;
  active: boolean;
  servers: CloudServer[];
  /** The default workspace. An explicit workspace choice overrides it. */
  runtime?: "cloud" | "mac";
  /** Whether the Worker is available beside paired Macs. Older relays omit this. */
  cloudAvailable?: boolean;
}

/** The Worker's response to `GET /v1/orgs`. Released relays may send older shapes. */
export type CloudServerWire = Omit<CloudServer, "id"> & { macId: string };
export type CloudOrgWire = Omit<CloudOrg, "servers" | "runtime" | "cloudAvailable"> & {
  servers: CloudServerWire[];
  runtime: "cloud";
  cloudAvailable: boolean;
};

/** The companion's organizations and their servers (`GET /api/cloud/places`). */
export interface CloudPlaces {
  orgs: CloudOrg[];
}

/** One session of the account (`GET /v1/me/sessions`), without its token. */
export interface CloudSession {
  id: string;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  ipAddress: string | null;
  userAgent: string | null;
  current: boolean;
}

/** The account and where it is signed in (`GET /api/cloud/account`). */
export interface CloudAccount {
  user: CloudUser;
  sessions: CloudSession[];
}

const str = (v: unknown) => (typeof v === "string" ? v : null);

/** Older relays can return an ISO timestamp. The Mac listing uses `id` instead of `macId`. */
export function decodeCloudServer(value: unknown): CloudServer | null {
  const server = value as Record<string, unknown> | null;
  const id = str(server?.macId) ?? str(server?.id);
  if (!id) return null;
  const seen = server?.lastSeenAt;
  const lastSeenAt = typeof seen === "number" ? seen : typeof seen === "string" ? Date.parse(seen) || null : null;
  return { id, name: str(server?.name) || "Mac", kind: server?.kind === "hosted" ? "hosted" : "mac", online: server?.online === true, lastSeenAt };
}

export function decodeCloudOrg(value: unknown): CloudOrg | null {
  const org = value as Record<string, unknown> | null;
  const id = str(org?.id);
  if (!id) return null;
  const servers = Array.isArray(org?.servers) ? org.servers.map(decodeCloudServer).filter((server) => server !== null) : [];
  return {
    id,
    name: str(org?.name) || "Organization",
    slug: str(org?.slug),
    logo: str(org?.logo),
    personal: org?.personal === true,
    plan: planOf(org?.plan),
    role: str(org?.role),
    active: org?.active === true,
    servers,
    ...(typeof org?.cloudAvailable === "boolean" ? { cloudAvailable: org.cloudAvailable } : {}),
    ...(org?.runtime === "cloud" || org?.runtime === "mac" ? { runtime: org.runtime } : {}),
  };
}

export function decodeCloudOrgs(value: unknown): CloudOrg[] {
  return Array.isArray(value) ? value.map(decodeCloudOrg).filter((org) => org !== null) : [];
}

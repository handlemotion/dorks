/** The Mac relay protocol (`docs/mobile.md`, "Link protocol"). */
export const RELAY_ACTOR_HEADER = "x-dorks-actor";
export const RELAY_MAX_IN_FLIGHT = 64;
export const RELAY_SILENT_MS = 70_000;
export const RELAY_REVOKED = 4401;
/** Older companions return the same refusal for an unsupported route. */
export const RELAY_UNAVAILABLE = "Not available from here";

type RequestId = number | string;
type Keepalive = { t: "ping" } | { t: "pong" };

export type RelayRequest = {
  t: "req";
  id: RequestId;
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: string;
};

export type ToMacRelay = RelayRequest | { t: "cancel"; id: RequestId } | Keepalive;

export type FromMacRelay =
  | { t: "head"; id: RequestId; status: number; headers?: Record<string, string> }
  | { t: "chunk"; id: RequestId; data: string }
  | { t: "end"; id: RequestId }
  | { t: "error"; id: RequestId; message: string }
  | Keepalive;

export interface PhonePairing {
  /** The display groups the code as `ABCD-2345`. */
  code: string;
  url: string;
  expiresAt: number;
}

/** The companion's link status (`GET /api/phone`). */
export interface PhoneStatus {
  cloudUrl: string | null;
  paired: boolean;
  macId: string | null;
  name: string | null;
  link: "off" | "connecting" | "online" | "offline";
  pairing: PhonePairing | null;
}

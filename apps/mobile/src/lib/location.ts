import type { MessageLocation } from "@dorks/shared";
import { File, Paths } from "expo-file-system";
import * as Location from "expo-location";
import { useSyncExternalStore } from "react";

/**
 * Share Location (Settings): when it is on and iOS allows it (when in use only), each message from this phone carries its coarse
 * location, so a dork can answer "near me" (packages/shared messageContext.ts). Off by default. The choice is a file in the app's
 * documents, so it goes with the app, and the location is taken only when a message is sent, never in the background.
 */
const flag = () => new File(Paths.document, "share-location");
const listeners = new Set<() => void>();

function readShared(): boolean {
  try {
    return flag().exists;
  } catch {
    return false;
  }
}
let shared = readShared();

function setShared(next: boolean) {
  try {
    const file = flag();
    if (next) file.create({ overwrite: true });
    else if (file.exists) file.delete();
  } catch {
    // Not saved: it still holds until the app restarts.
  }
  shared = next;
  if (!next) last = undefined;
  for (const l of listeners) l();
}

export type ShareLocationResult = { ok: true } | { ok: false; settings: boolean };

/** The Settings switch: its state, and turning it on (which asks iOS once) or off. */
export function useShareLocation() {
  const on = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    () => shared,
  );
  const set = async (next: boolean): Promise<ShareLocationResult> => {
    if (!next) {
      setShared(false);
      return { ok: true };
    }
    const permission = await Location.requestForegroundPermissionsAsync().catch(() => null);
    if (permission?.status !== Location.PermissionStatus.GRANTED) return { ok: false, settings: !permission || !permission.canAskAgain };
    setShared(true);
    void sendLocation(); // ready for the first message
    return { ok: true };
  };
  return [on, set] as const;
}

/** A fix this recent is reused as is: a chat sends many messages from the same place. */
const FRESH_MS = 5 * 60_000;
/** Taking a fix may not hold a message back longer than this; it goes without one. */
const FIX_TIMEOUT_MS = 4_000;
const GEOCODE_TIMEOUT_MS = 2_000;
let last: MessageLocation | undefined;
let pending: Promise<MessageLocation | undefined> | undefined;

const within = <T>(ms: number, p: Promise<T>) => Promise.race([p, new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), ms))]);
const coarse = (n: number) => Math.round(n * 100) / 100;

/**
 * The location a message sends now: undefined unless the owner shares it and iOS still allows it. Coarse before it leaves the phone
 * (two decimals, about a kilometre), named by the reverse geocoder at that coarse point.
 */
export function sendLocation(): Promise<MessageLocation | undefined> {
  if (!shared) return Promise.resolve(undefined);
  if (last && Date.now() - last.at < FRESH_MS) return Promise.resolve(last);
  pending ??= locate().finally(() => (pending = undefined));
  return pending;
}

type Place = Pick<MessageLocation, "city" | "region" | "country">;
const named = (s: string | null | undefined) => s?.trim() || undefined;

/** The geocoder's name for a coarse point; the last one is kept, since a chat sends many messages from the same place. */
let place: { key: string; value: Place } | undefined;
async function placeAt(lat: number, lon: number): Promise<Place> {
  const key = `${lat},${lon}`;
  if (place?.key === key) return place.value;
  const a = await within(
    GEOCODE_TIMEOUT_MS,
    Location.reverseGeocodeAsync({ latitude: lat, longitude: lon })
      .then((r) => r[0])
      .catch(() => undefined),
  );
  if (!a) return {};
  const value: Place = {};
  if (named(a.city)) value.city = named(a.city);
  if (named(a.region)) value.region = named(a.region);
  const country = named(a.isoCountryCode) ?? named(a.country);
  if (country) value.country = country;
  place = { key, value };
  return value;
}

async function locate(): Promise<MessageLocation | undefined> {
  try {
    if ((await Location.getForegroundPermissionsAsync()).status !== Location.PermissionStatus.GRANTED) return undefined;
    const fix =
      (await Location.getLastKnownPositionAsync({ maxAge: FRESH_MS, requiredAccuracy: 5_000 })) ??
      (await within(FIX_TIMEOUT_MS, Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Low })));
    if (!fix) return last;
    const lat = coarse(fix.coords.latitude);
    const lon = coarse(fix.coords.longitude);
    const next: MessageLocation = {
      lat,
      lon,
      ...(fix.coords.accuracy != null ? { accuracy: Math.round(fix.coords.accuracy) } : {}),
      ...(await placeAt(lat, lon)),
      at: Math.round(fix.timestamp),
    };
    if (!shared) return undefined; // turned off while it looked
    last = next;
    return next;
  } catch {
    return undefined;
  }
}

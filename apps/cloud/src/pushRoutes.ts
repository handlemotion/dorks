import { Hono, type Context } from "hono";
import { DEVICE_ID, EXPO_TOKEN, pushSettings, registerDeviceCached, setPushSettings, unregisterDevice } from "./runtime/push";
import type { RuntimeEnv } from "./runtime/env";
import { session, type AppEnv } from "./session";
import { fail } from "./util";

/**
 * Push notifications for the signed-in member (src/runtime/push.ts, docs/mobile.md "Notifications"):
 *
 *   PUT    /v1/push/devices/:deviceId   {token, platform?: "ios"}: this install's Expo push token (registered again whenever it changes)
 *   DELETE /v1/push/devices/:deviceId   sign-out: the install gets nothing more
 *   GET    /v1/push/settings            {enabled, muted: dorkId[]}
 *   PATCH  /v1/push/settings            {enabled?, muted?: {[dorkId]: boolean}}
 */
export const pushRoutes = new Hono<AppEnv>();
const renv = (c: Context<AppEnv>) => c.env as RuntimeEnv;
const body = async (c: Context<AppEnv>) => ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;

pushRoutes.put("/v1/push/devices/:deviceId", session, async (c) => {
  const deviceId = c.req.param("deviceId")!;
  const { token, platform = "ios" } = await body(c);
  if (!DEVICE_ID.test(deviceId)) return fail(400, "invalid", "deviceId is 8 to 64 letters, digits and dashes");
  if (typeof token !== "string" || !EXPO_TOKEN.test(token)) return fail(400, "invalid", "token must be an Expo push token");
  if (platform !== "ios") return fail(400, "invalid", "platform must be ios");
  await registerDeviceCached(renv(c), c.get("userId"), deviceId, token, platform);
  return c.json({});
});

pushRoutes.delete("/v1/push/devices/:deviceId", session, async (c) => {
  await unregisterDevice(renv(c), c.get("userId"), c.req.param("deviceId")!);
  return c.json({});
});

pushRoutes.get("/v1/push/settings", session, async (c) => c.json(await pushSettings(renv(c), c.get("userId"))));

pushRoutes.patch("/v1/push/settings", session, async (c) => {
  const { enabled, muted } = await body(c);
  if (enabled !== undefined && typeof enabled !== "boolean") return fail(400, "invalid", "enabled must be true or false");
  const mutes = muted === undefined ? {} : muted;
  if (!mutes || typeof mutes !== "object" || Array.isArray(mutes)) return fail(400, "invalid", "muted maps dork ids to true or false");
  const entries = Object.entries(mutes);
  if (entries.length > 100 || entries.some(([id, v]) => typeof v !== "boolean" || !/^[A-Za-z0-9_-]{1,64}$/.test(id))) return fail(400, "invalid", "muted maps dork ids to true or false");
  await setPushSettings(renv(c), c.get("userId"), { enabled: enabled as boolean | undefined, muted: Object.fromEntries(entries) as Record<string, boolean> });
  return c.json(await pushSettings(renv(c), c.get("userId")));
});

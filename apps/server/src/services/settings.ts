import { DEFAULT_COMMENT_POLICY } from "@dorks/shared";
import { fail, touch, type App } from "../app";
import { update } from "../db";

// This computer's one setting: Always allow (`localAlwaysAllow`), every cloud session may use this computer without asking
// (docs/local-access.md). Everything else a session reads from its settings is its org's, on Dorks Cloud.

export const localAlwaysAllow = (app: App): boolean => !!app.db.get<{ v: number }>("SELECT local_always_allow AS v FROM settings WHERE id = 1")?.v;

/**
 * `GET /api/settings` in the client's `Settings` shape (packages/client/src/types.ts), so the Mac app reads this computer's settings
 * as it reads an org's: `localAlwaysAllow` is real, the rest are fixed values for the fields every server answers with.
 */
export function settingsView(app: App) {
  return {
    claudeToken: false,
    boatKey: false,
    boatOrg: null,
    baseSnapshotId: null,
    github: { configured: false, login: null },
    sleepMinutes: 5,
    commentPolicy: DEFAULT_COMMENT_POLICY,
    localAlwaysAllow: localAlwaysAllow(app),
  };
}

export function setLocalAlwaysAllow(app: App, on: boolean) {
  update(app.db, "settings", { id: 1 }, { localAlwaysAllow: on });
  touch(app, { t: "settings" });
}

/** `PUT /api/settings`: only `localAlwaysAllow` (the route refuses anything else). */
export function updateSettings(app: App, patch: { localAlwaysAllow?: unknown }) {
  if (patch.localAlwaysAllow === undefined) return;
  if (typeof patch.localAlwaysAllow !== "boolean") fail("invalid", "localAlwaysAllow must be true or false");
  const on = patch.localAlwaysAllow;
  app.db.tx(() => setLocalAlwaysAllow(app, on));
}

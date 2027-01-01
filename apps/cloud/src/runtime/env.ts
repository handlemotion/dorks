import type { RealtimeEnv } from "../realtime/index.ts";

/** The Worker's environment as the runtime reads it: the generated Env plus its secrets. */
export type RuntimeEnv = Env &
  RealtimeEnv & {
    /** Base64, 32 bytes: each org's secrets key is derived from it (HKDF, info = org id). Losing it loses every org's secrets. */
    ORG_SECRETS_KEK?: string;
    /** HMAC key for per-session bridge secrets (core lib/bridgeAuth.ts). */
    BRIDGE_SECRET_KEY?: string;
    /** Idle minutes before a session's box is paused (default 5); RUNTIME_SLEEP_MS overrides it in development. */
    RUNTIME_SLEEP_MS?: string;
    /** Dorks' base snapshot on its own Boat account, for Dorks Cloud orgs' sandboxes (a var). */
    CLOUD_BOAT_SNAPSHOT?: string;
    /** Dorks Teams' base snapshot: CLOUD_BOAT_SNAPSHOT's Boat share code (a var), which any team's Boat key creates sandboxes from. */
    BOAT_BASE_SHARE?: string;
    DEV?: string;
    /** DEV=1 only: a fake Boat for session boxes (create, pause, resume), so their lifecycle runs locally without real sandboxes. */
    DEV_SESSION_BOAT_URL?: string;
    /** DEV=1 only: local HTTP control server (apps/cloud/container/entrypoint.mjs) for NerdContainer without Docker-in-Miniflare. */
    DEV_NERD_CONTAINER_URL?: string;
    /** "1": Codex workers in the cloud on Codex's own ChatGPT login (src/runtime/codex.ts hostedCodexOn). Unset: off. */
    HOSTED_CODEX?: string;
    /** Pi dorks (src/runtime/brain.ts): "1" or "*" for every org, else a comma list of org ids. Unset: off. */
    PI_BRAIN?: string;
    /** The brain's model: an Anthropic model id (default claude-opus-5-5, DEFAULT_BRAIN_MODEL), or "scripted" for tests. */
    PI_BRAIN_MODEL?: string;
    /** The brain's web (brainTools.ts): "live" (Workers AI, Browser Run) or "fake" (brainFixtures.ts). Unset: live unless DEV is set. */
    BRAIN_WEB?: string;
    /** Secret: the DSN the Worker reports errors nothing else sees to (sentryReport.ts: a pi brain's Pi reports). Unset: logged only. */
    SENTRY_DSN?: string;
    /** The Sentry environment of those reports (default "production"). */
    SENTRY_ENVIRONMENT?: string;
    /** Secret, optional: Expo's access token, when the Expo project requires one to send pushes (src/runtime/push.ts). */
    EXPO_ACCESS_TOKEN?: string;
    /** Where pushes are sent instead of Expo's push service (a local fake in development). */
    PUSH_URL?: string;
    /** Where push receipts are read instead of Expo's receipt service (a local fake in development). */
    PUSH_RECEIPTS_URL?: string;
    /**
     * Secret: Dorks' own ElevenLabs API key for dictation on a plan that includes it (src/runtime/dictation.ts). It only ever makes
     * one-use tokens: never sent to a browser, a model, a box or a log. Unset: recordings run on Google.
     */
    DICTATION_ELEVENLABS_API_KEY?: string;
    /** DEV=1 only: ElevenLabs' stand-in for tokens and the stream (scripts/fake-elevenlabs-dictation.mjs). */
    DICTATION_ELEVENLABS_URL?: string;
    /** Secret: the same with Google, for apps from before ElevenLabs. With neither key there is no dictation on Dorks' account. */
    DICTATION_GOOGLE_API_KEY?: string;
    /** DEV=1 only: where dictation's tokens are made instead of Google (a local fake in development). */
    DICTATION_GOOGLE_URL?: string;
  };

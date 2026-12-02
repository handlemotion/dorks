-- When the session's current box's bridge first called POST /v1/bridge/:id/connect (src/runtime/bridge.ts). Cleared before a new box
-- is created (src/runtime/jobs.ts), so a stalled session's watchdog can tell "the bridge never reached us" from "it connected but
-- never got ready" (src/runtime/stall.ts).
alter table runtime_sessions add column bridge_connected_at integer;

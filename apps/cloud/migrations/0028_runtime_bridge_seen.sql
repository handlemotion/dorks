-- The bridge's last call to the Worker (any authenticated /v1/bridge/:id/* request; its heartbeat is every 30 s), so the minute cron can
-- tell a box whose bridge died or hung from one that is merely quiet, and restart that bridge (src/runtime/timers.ts, kickLostBridges).
-- bridge_kicked_at: when the cron last asked Boat to start it again, so a box that stays silent is not asked every minute.
alter table runtime_sessions add column bridge_seen_at integer;
alter table runtime_sessions add column bridge_kicked_at integer;

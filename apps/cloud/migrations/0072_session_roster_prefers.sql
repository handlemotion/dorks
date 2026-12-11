-- The provider a member's model guide prefers for a session's task when it was not connected, so the session ran on the best connected
-- model instead (src/runtime/roster.ts, docs/roster.md). The worker's card says so once, with a Connect link. Null: the guide was met.
alter table runtime_sessions add column roster_prefers text;

-- Phase 4 (src/runtime/bridge.ts): what the bridge reports about its agent, for configure's resume after a pause or a new box.
alter table runtime_sessions add column agent_session_id text;
alter table runtime_sessions add column agent_model text;

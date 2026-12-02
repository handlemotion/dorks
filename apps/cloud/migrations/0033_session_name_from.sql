-- Auto titles (handlemotion/dorks infra/bridge/src/title.ts): the first message of a session still titled after it, sent to the bridge
-- as configure's `nameFrom` so it asks a small model for a short name. Cleared once the bridge's `title` frame lands or the user
-- renames the session; null for sessions from before this, which keep their titles.
alter table runtime_sessions add column name_from text;

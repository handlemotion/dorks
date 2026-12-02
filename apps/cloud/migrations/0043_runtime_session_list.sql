-- Seek straight to the requested active or archived list, even when most of the org's sessions are in the other list.
CREATE INDEX runtime_sessions_list_idx
ON runtime_sessions (org_id, archived, last_activity_at)
WHERE deleting = 0;

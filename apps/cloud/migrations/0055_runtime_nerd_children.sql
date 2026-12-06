-- Nerds (handlemotion/dorks docs/modes.md): the nerd that started a session with dork_create. The app lists such a session inside its
-- nerd (Dork.parentId), not in the sidebar. A thread started by a plain session has none: it is the sidebar's own.
alter table runtime_sessions add column parent_id text;

-- Auto-resolve (handlemotion/dorks docs/crew.md, "Auto-resolve"): a dork's finished workers are archived for it, so they drop into
-- the sidebar's Done group. On a dork: how many hours a settled worker with nothing open waits first (null: the default, 24; 0: off).
alter table runtime_sessions add column auto_resolve_hours integer;
-- On a worker: when the sweep archived it. A worker the owner brings back is never resolved again.
alter table runtime_sessions add column auto_resolved_at integer;

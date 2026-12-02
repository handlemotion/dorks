-- Which provider made a session's box: 'teams' (the org's own Boat key) or 'cloud' (Dorks' account, the org's cloud-credit key and
-- environment). Operations on an existing box use that one, not the org's current plan: after a switch between Dorks Teams and
-- Dorks Cloud the old key still owns the old box (src/runtime/jobs.ts). NULL for boxes made before this: the current plan then.
alter table runtime_sessions add column box_provider text;

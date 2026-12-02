-- Replay reports handed off by the bridge and picked up by the Worker.
alter table prodlike_runs add column report text;
alter table prodlike_runs add column final_metrics text;
alter table prodlike_runs add column next_attempt_at integer;
alter table prodlike_runs add column sample_rate real;
create index prodlike_runs_finalization_idx on prodlike_runs (next_attempt_at) where state = 'ingesting';

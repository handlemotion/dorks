-- Automatic rebuilds of a drifted image (src/runtime/buildDrift.ts) no longer wait a day between them; only failures back off.
-- refresh_failures: automatic rebuilds in a row that could not start, failed or were cancelled (reset by a successful image run);
-- refresh_error: the last one's reason, for the build's page. refresh_at stays the last try or failure.
alter table builds add column refresh_failures integer not null default 0;
alter table builds add column refresh_error text;

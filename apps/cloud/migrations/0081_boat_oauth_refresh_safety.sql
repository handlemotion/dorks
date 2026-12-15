-- Boat's sign-in (src/runtime/boatAuth.ts) survives a refresh whose answer never arrived. The lease row stays (released by setting
-- until to 0) and carries the refresh in flight: a hash of the refresh token sent to Boat and when it was sent, written before the call
-- and cleared once the new tokens are stored, so the next holder repeats the same request inside Boat's one-minute grace window
-- instead of sending it again later (which Boat treats as a replay that ends the grant). It also keeps the last failure and, when Boat
-- refused the grant itself, why and when, for Settings and the owner's notice.
alter table boat_oauth_refresh add column attempt_hash text;
alter table boat_oauth_refresh add column attempt_at integer;
alter table boat_oauth_refresh add column failures integer not null default 0;
alter table boat_oauth_refresh add column retry_at integer;
alter table boat_oauth_refresh add column last_error text;
alter table boat_oauth_refresh add column last_error_at integer;
alter table boat_oauth_refresh add column revoked_reason text;
alter table boat_oauth_refresh add column revoked_at integer;

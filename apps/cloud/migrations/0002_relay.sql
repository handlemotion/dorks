-- Paired Macs and pairings in progress. Times are epoch milliseconds.
create table macs (
  id text primary key,
  user_id text not null references "user" ("id") on delete cascade,
  name text not null,
  token_hash text not null unique,
  created_at integer not null,
  last_seen_at integer,
  revoked_at integer
);
create index macs_user_id_idx on macs (user_id);

create table pairings (
  id text primary key,
  code text not null unique,
  poll_token_hash text not null unique,
  name text not null,
  user_id text references "user" ("id") on delete cascade,
  mac_id text,
  -- The Mac's token in clear only between the claim and the first poll that delivers it, then null.
  mac_token text,
  expires_at integer not null,
  created_at integer not null
);

-- Fixed one-minute windows per key (route and client IP).
create table rate_limits (
  key text primary key,
  window_start integer not null,
  count integer not null
);

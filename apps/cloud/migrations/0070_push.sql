-- Push notifications to members' phones (src/runtime/push.ts, docs/mobile.md "Notifications"). Only a dork's own turns are pushed, to the
-- member who owns it; a worker's turns and tool activity never are.
-- push_devices: one row per installed app (device_id is the app's own id for the install), with its Expo push token. A token belongs
-- to one device at a time: a phone that signs in to another account moves it.
create table push_devices (
  device_id text primary key,
  user_id text not null references "user" (id) on delete cascade,
  token text not null,
  platform text not null default 'ios',
  created_at integer not null,
  updated_at integer not null
);
create unique index push_devices_token on push_devices (token);
create index push_devices_user on push_devices (user_id);

-- The member's switch for every device (no row: on), and the dorks they muted.
create table push_prefs (
  user_id text primary key references "user" (id) on delete cascade,
  enabled integer not null default 1,
  updated_at integer not null
);
create table push_mutes (
  user_id text not null references "user" (id) on delete cascade,
  dork_id text not null,
  created_at integer not null,
  primary key (user_id, dork_id)
);

-- Which dork's chat each of a member's clients shows right now (a heartbeat; a row older than VIEWING_MS no longer counts). A turn
-- that ends while its owner looks at that chat on any device is not pushed.
create table push_viewing (
  user_id text not null,
  client_id text not null,
  dork_id text not null,
  at integer not null,
  primary key (user_id, client_id)
);
create index push_viewing_dork on push_viewing (dork_id, user_id, at);

-- The last turn (its turn_complete seq) a push went out for: one push per turn, however often turn_idle is retried.
alter table runtime_sessions add column push_seq integer;

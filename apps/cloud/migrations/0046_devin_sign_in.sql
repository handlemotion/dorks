create table devin_sign_ins (
  org_id text primary key references "organization"(id) on delete cascade,
  attempt text not null,
  created_at integer not null,
  box_id text,
  url text,
  finishing integer not null default 0
);

-- Teams: Better Auth's organization and jwt plugins (from pnpm auth:schema), a personal org for every existing
-- user, and servers owned by an org instead of a user. Better Auth's dates are ISO-8601 text.

alter table "session" add column "activeOrganizationId" text;

create table "organization" ("id" text not null primary key, "name" text not null, "slug" text not null unique, "logo" text, "createdAt" date not null, "metadata" text, "personalUserId" text);

create table "member" ("id" text not null primary key, "organizationId" text not null references "organization" ("id") on delete cascade, "userId" text not null references "user" ("id") on delete cascade, "role" text not null, "createdAt" date not null);

create table "invitation" ("id" text not null primary key, "organizationId" text not null references "organization" ("id") on delete cascade, "email" text not null, "role" text, "status" text not null, "expiresAt" date not null, "createdAt" date not null, "inviterId" text not null references "user" ("id") on delete cascade);

create table "jwks" ("id" text not null primary key, "publicKey" text not null, "privateKey" text not null, "createdAt" date not null, "expiresAt" date, "alg" text, "crv" text);

create index "member_organizationId_idx" on "member" ("organizationId");

create index "member_userId_idx" on "member" ("userId");

create index "invitation_organizationId_idx" on "invitation" ("organizationId");

create index "invitation_email_idx" on "invitation" ("email");

-- One personal org per user (src/teams.ts creates it on sign-up from now on).
create unique index organization_personal_user_idx on "organization" ("personalUserId");

insert into "organization" ("id", "name", "slug", "createdAt", "personalUserId")
select lower(hex(randomblob(16))), 'Personal', 'personal-' || lower(hex(randomblob(8))), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), "id"
from "user";

insert into "member" ("id", "organizationId", "userId", "role", "createdAt")
select lower(hex(randomblob(16))), "id", "personalUserId", 'owner', "createdAt" from "organization" where "personalUserId" is not null;

update "session" set "activeOrganizationId" = (select o."id" from "organization" o where o."personalUserId" = "session"."userId");

-- Servers belong to an org. user_id stays as who paired it. kind: 'mac' (paired) or 'hosted' (run by Dorks).
alter table macs add column org_id text references "organization" ("id") on delete cascade;
alter table macs add column kind text not null default 'mac' check (kind in ('mac', 'hosted'));
update macs set org_id = (select o."id" from "organization" o where o."personalUserId" = macs.user_id);
create index macs_org_id_idx on macs (org_id);

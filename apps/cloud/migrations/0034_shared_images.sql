-- Artifacts for cloud sessions: the screenshots an agent shared (screenshot_share, the bridge's `share_image`) are listed in the session
-- view's `images` (apps/server's DorkView), with their caption and pixel size. Attachments and imported images keep `shared = 0`.
alter table org_images add column shared integer not null default 0;
alter table org_images add column caption text;
alter table org_images add column width integer;
alter table org_images add column height integer;
create index org_images_dork_idx on org_images (dork_id, created_at);
-- Smaller copies for tiles and thumbnail strips (GET .../images/:id?w=640), made once on first request; `data` null: the original is
-- no larger, serve it. Deleted with their image.
create table org_image_thumbs (
  org_id text not null,
  id text not null,
  width integer not null,
  mime text,
  data blob,
  primary key (org_id, id, width),
  foreign key (org_id, id) references org_images (org_id, id) on delete cascade
);

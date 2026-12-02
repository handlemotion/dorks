-- The Verification's production database is the build's, not the org's (docs/prod-like-testing.md, "Setup"): each build names its
-- own production (a read-only URL, or a Neon project with the team's own Neon), has its own masked parent, columns and masking rules.
-- The org keeps only where the copies live (hosted by Dorks in a region, or the team's own Neon), the Neon connection, the salt, the
-- hosted project's usage, and the parents still to delete. Nothing to carry over: no org had a production URL saved yet.

-- One row per build with a production database. source is JSON without any credential: {kind: "neon", projectId, branchId, database}
-- or {kind: "url", projectId, database} (projectId: the org's copy project, project_id below); the URL sealed apart (purpose
-- prodlike-source-url|<build>). columns, rules, rules_by, rules_at, parent: as org_prodlike had them (0025), for this build.
create table build_prodlike (
  org_id text not null,
  build_id text not null,
  source text,
  source_url_enc text,
  columns text,
  rules text,
  rules_by text,
  rules_at integer,
  parent text,
  updated_by text,
  updated_at integer not null,
  primary key (org_id, build_id)
);
create index build_prodlike_build on build_prodlike (build_id);

-- Which build a copy run is of.
alter table prodlike_builds add column build_id text;
create index prodlike_builds_build on prodlike_builds (build_id, created_at);

-- Which build a session's branch came from, and the config it was made with (JSON NeonConfig, no credential), so the destroy job
-- deletes it even after the build's production changed or the build is gone.
alter table session_db_branches add column build_id text;
alter table session_db_branches add column source text;

-- The org's one copy project: hosted, its project in Dorks' Neon organization; with its own Neon, the project Dorks made in the team's
-- account for URL sources. retired (0025) now holds {projectId, branchId, name}: parents of any build still to delete.
alter table org_prodlike add column project_id text;

-- A platform-custody request's target: for twin_url, the build the URL is for.
alter table runtime_input_requests add column custody_ref text;

-- Carried over (cheap, so nothing leaks at Neon): the copy project, parents still to delete, and the config of branches still open.
update org_prodlike set project_id = json_extract(source, '$.projectId') where json_extract(source, '$.kind') = 'url';
update org_prodlike set retired = (select json_group_array(json_set(value, '$.projectId', json_extract(org_prodlike.source, '$.projectId'))) from json_each(org_prodlike.retired)) where source is not null;
update org_prodlike set retired = json_insert(retired, '$[#]', json_object('projectId', json_extract(source, '$.projectId'), 'branchId', json_extract(parent, '$.branchId'), 'name', json_extract(parent, '$.name'))) where source is not null and parent is not null;
update session_db_branches set source = (select config from org_data_sources d where d.org_id = session_db_branches.org_id and json_extract(d.config, '$.managed') = 1) where source is null;
-- The org-level data source setup published; v0's hand-set sources (no `managed`) stay.
delete from org_data_sources where json_extract(config, '$.managed') = 1;

alter table org_prodlike drop column source;
alter table org_prodlike drop column source_url_enc;
alter table org_prodlike drop column columns;
alter table org_prodlike drop column rules;
alter table org_prodlike drop column rules_by;
alter table org_prodlike drop column rules_at;
alter table org_prodlike drop column parent;
alter table org_prodlike drop column twin;

-- Existing build settings and drafts keep their startup options when replay options are retired.
update builds
set preview_env = json_remove(preview_env, '$.load', '$.rounds', '$.requests', '$.concurrency', '$.profile')
where json_valid(preview_env);

update build_drafts
set twin = json_remove(twin, '$.load', '$.rounds', '$.requests', '$.concurrency', '$.profile')
where json_valid(twin);

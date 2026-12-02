-- Local sessions (src/runtime/macBox.ts): where a session runs. 'cloud': a Boat sandbox of the org; 'local': a bridge on its starter's
-- Mac (mac_id), with their own CLI logins.
alter table runtime_sessions add column location text not null default 'cloud';
alter table runtime_sessions add column mac_id text;

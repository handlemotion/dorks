-- "Move to cloud" has two kinds of import (src/runtime/imports.ts createImport): 'takeover', the org's own Mac hands it over (a team, or
-- the personal workspace on a paid plan), and 'copy', the caller's personal Mac copies its workspace into another org they manage.
alter table runtime_imports add column kind text not null default 'takeover';

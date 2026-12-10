-- A dork's face (apps/web DorkFace): the seed its avatar is drawn from. New dork shows the face it will have and sends its seed here, so
-- every list shows that same face. NULL: the face is drawn from the session's id, as every session before this column.
alter table runtime_sessions add column face_seed text;

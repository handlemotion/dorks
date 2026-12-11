-- Search across a workspace's chats (src/runtime/messageSearch.ts, GET /api/search): what people wrote to a dork and the reply that ended
-- each of its turns, kept as text with a full-text index (FTS5, external content: the index holds tokens, the rows hold the text).
-- Written in the same batch as the transition that sent or ended it (lifecycle.ts dispatch); deleted with the session.
create table runtime_messages (
  id integer primary key,
  org_id text not null,
  session_id text not null,
  -- 'user' (a person or an automation wrote it) or 'agent' (the reply a turn ended on)
  role text not null,
  text text not null,
  created_at integer not null
);
create index runtime_messages_session on runtime_messages (session_id);
create index runtime_messages_org on runtime_messages (org_id, created_at);
create virtual table runtime_messages_fts using fts5(text, content = 'runtime_messages', content_rowid = 'id', tokenize = 'unicode61 remove_diacritics 2', prefix = '2 3');
create trigger runtime_messages_ai after insert on runtime_messages begin
  insert into runtime_messages_fts (rowid, text) values (new.id, new.text);
end;
create trigger runtime_messages_ad after delete on runtime_messages begin
  insert into runtime_messages_fts (runtime_messages_fts, rowid, text) values ('delete', old.id, old.text);
end;

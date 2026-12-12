-- Each member's own speech-to-text key for dictation (src/runtime/dictation.ts, docs/dictation.md): a Google API key today, sealed
-- under a key derived for the member, like their model credentials (0063). One row per member and provider.
create table user_dictation_credentials (
  user_id text not null,
  provider text not null,
  value_enc text not null,
  created_at integer not null,
  updated_at integer not null,
  primary key (user_id, provider)
);

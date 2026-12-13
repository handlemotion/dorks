-- Moving a dork to another runtime (src/runtime/agentSwitch.ts): the note its new runtime's first session is briefed with, and
-- whether the move still waits for the new runtime's first message (the picker's "Switches to … on the next message").
alter table runtime_sessions add column handoff text;
alter table runtime_sessions add column switch_pending integer not null default 0;

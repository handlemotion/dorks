-- Crews (handlemotion/dorks docs/crew.md): a nerd's worker says what it is doing (status_set). status_note lasts its turn; needs_you,
-- set when only the owner can unblock it, lasts until it takes a message. The nerd's Sessions list shows both.
alter table runtime_sessions add column status_note text;
alter table runtime_sessions add column needs_you text;
-- The last finished turn (its turn_complete seq) reported to the worker's nerd: every later one is reported, in order.
alter table runtime_sessions add column crew_reported_seq integer;

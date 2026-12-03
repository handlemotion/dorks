-- The order queued messages go out in: PUT /dorks/:id/queue reorders them (the composer's drag handle), and Send now puts one first
-- while it stops the running turn. Oldest first among equals, so the messages already queued keep their order.
alter table runtime_queued_messages add column position integer not null default 0;

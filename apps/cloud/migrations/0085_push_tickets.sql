-- Pending Expo push tickets to verify via /api/v2/push/getReceipts (apps/cloud src/runtime/push.ts).
-- Expo's /push/send returns status "ok" when queued; actual APNs failures (InvalidCredentials, DeviceNotRegistered)
-- arrive asynchronously in push receipts.
create table push_tickets (
  id text primary key,
  token text not null,
  session_id text,
  created_at integer not null
);
create index push_tickets_created on push_tickets (created_at);

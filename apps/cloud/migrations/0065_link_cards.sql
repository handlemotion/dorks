-- Link cards (src/runtime/linkCards.ts): the title, description, image and domain read from a page a dork shared with link_share,
-- kept per org so a chat's cards load without reading the page again. A read card is fresh for a day, a fallback one (the page could not
-- be read) for an hour; rows past 30 days are swept when the org writes a new one. `url` is the link without its #fragment.
create table link_cards (
  org_id text not null,
  url text not null,
  card text not null,
  unfurled integer not null,
  fetched_at integer not null,
  primary key (org_id, url)
);
create index link_cards_age on link_cards (org_id, fetched_at);

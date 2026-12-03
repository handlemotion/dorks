# A seed shaped like production

The goal is the same query plans and the same edge cases as production, from data that never belonged to anyone.

## 1. Learn the shape (no rows)

Ask the user for these, or for a read-only aggregate query result they run themselves. Only numbers and enum values come back:

```sql
-- rows per table
SELECT relname, n_live_tup FROM pg_stat_user_tables ORDER BY n_live_tup DESC;
-- a one-to-many fan-out: orders per customer
SELECT percentile_cont(ARRAY[0.5, 0.9, 0.99]) WITHIN GROUP (ORDER BY n), max(n)
FROM (SELECT customer_id, count(*) n FROM orders GROUP BY 1) t;
-- null rate and longest value of a column
SELECT avg((notes IS NULL)::int), max(length(notes)) FROM orders;
-- enum values in use, with counts
SELECT status, count(*) FROM orders GROUP BY 1;
```

When the user cannot run them, read the schema, the migrations and the app's own limits (page sizes, validations) and choose
honest guesses: a long tail (most customers have few rows, a few have thousands), some nulls in every nullable column, the longest
value the column allows.

## 2. Write the seed

- Deterministic: a fixed random seed, so base and head (and every session) get the same data.
- Scaled: production's row counts divided by a factor you state (`SCALE=100`), with the tail kept: generate the few huge customers
  on purpose, they are where the N+1 and the timeouts live.
- Edge cases on purpose: unicode and right-to-left names, emoji, the longest allowed strings, zero-row and one-row relations,
  timestamps across a DST change and the year boundary, soft-deleted rows.
- Fast: batch inserts (`COPY`, `INSERT … SELECT generate_series`, the ORM's `createMany`), not one row per round trip. Aim for under
  a minute.
- Idempotent: safe to run twice (truncate the seeded tables first, or upsert).

```js
// .dorks/seed.mjs: SCALE=100 of production's shape
import { faker } from "@faker-js/faker";
faker.seed(1);
const customers = Array.from({ length: 2_000 }, (_, i) => ({ id: i + 1, name: faker.person.fullName(), email: `user_${i + 1}@example.com` }));
// the long tail: most customers 1-3 orders, 1% of them 500+
const ordersFor = (i) => (i % 100 === 0 ? 500 + faker.number.int(1500) : faker.number.int({ min: 0, max: 3 }));
```

## 3. Wire it in

- `seed` in `.dorks/verification.json` (or the build's Verification): `verification_start` runs it on the candidate branch before the
  first request.
- Put the heavy rows in the load on purpose: in the seed above, customer 1, 101 and 201 have hundreds of orders, so load
  `/customers/1/orders` beside an ordinary `/customers/7/orders`.

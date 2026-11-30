# Prod-like data, sanitized

Tests against an empty database or three hand-written rows miss what breaks in production: the N+1 at 10,000 rows, the null in a
column every fixture fills, the unicode name, the customer with 4,000 orders. This skill gets production's **shape** into this box
without its **people**.

## First: what the box already has

- **Teams box with a data source**: the app's database variable (the SessionStart line names it) is already a branch of scrubbed
  production, yours alone, deleted with the box. Use it; do not build your own copy. Each `verification_run` half gets a fresh one.
- **No data source**: the database is whatever the build starts. Make it realistic with one of the ways below.

## Ways in, safest first

1. **Production traffic as load** (no data leaves production's systems): `verification_traffic {file}` on an access log, a HAR or a
   Sentry export. See the verification skill's load reference (skill://verification/references/load.md).
2. **Synthetic data shaped like production**: ask the user, or read from production's own read-only aggregates, the shape only:
   row counts per table, the distribution of the columns that matter (orders per customer, items per order, null rates, the longest
   values), the enum values in use. Then write a seed that generates that shape with a fixed random seed (`@faker-js/faker` with
   `faker.seed(1)`, Python `Faker.seed(1)`), and commit the seed, not its output. See [shape](references/shape.md).
3. **A scrubbed export the user gives you**: run the checks in [sanitize](references/sanitize.md) before anything reads it, keep it
   outside the repository (`/tmp`), load it into the box's database, and never commit it.
4. **Production's real data, scrubbed by the platform**: that is the Teams data source. When the owner wants it, propose it with the
   machine-setup skill (`machine_draft` `verification`: `envVar`, `orm`, `migrations`, `evidence`). Production is the build's: the
   owner gives this build's production through a secure form (in this chat once the draft is approved, or on the build's page);
   you never see its URL. Production can be any Postgres (Neon, Supabase, RDS, PlanetScale Postgres); MySQL
   is not supported yet, so for a MySQL app use way 2.

   When you propose it, tell the owner in plain words how private it is, before they paste anything (these are facts the platform
   enforces, so say them as they are, and nothing more):
   - Give a **read-only** database user. Its URL goes into a secure form, is stored encrypted, and no agent (you included) sees it.
   - Personal columns (names, emails, phones, addresses, IPs, dates of birth) are **masked as they are copied**: real values are never
     stored. The owner reviews the rules on the build's page (Verification, Masking).
   - **Fail closed**: a build stops on a personal column with no rule, or on a real email left in the copy.
   - Hosted, the copy lives in a project of the team's own, in the region they pick, shared with no other team. Each session gets its
     own branch and login, deleted when the session ends; deleting the copy (or leaving Teams) deletes it.

## Rules

- **Never** ask for, accept in the chat, print or store production credentials or a connection string. If one is needed, the owner
  enters it through the secure form; for any other secret, ask with `input_request` and use the placeholder it gives you, without
  reading the value.
- **Never commit** production rows, exports, dumps, HARs, logs or screenshots of customer data, even scrubbed. Commit generators and
  sanitized load files only. Put the raw files in `/tmp` and delete them when you are done.
- **Fail closed**: when a check in [sanitize](references/sanitize.md) finds anything, do not use the file. Tell the user what was found
  (the column and the kind, never the value).
- Scrubbed is not anonymous: free text, JSON columns and file blobs carry names and emails past column rules. Treat every text
  column as personal until checked.

# Sanitizing a file before it is used

For an export, a dump, a CSV or a JSON fixture someone hands you. Run every step; stop at the first finding.

## 1. Where it lives

Move it out of the repository first (`mv export.csv /tmp/`). `git status` must not list it. `.gitignore` is not enough: an agent's
`git add -A` or a later session can still pick it up.

## 2. Columns by name

These are personal or secret whatever their content: replace them, do not keep them.

| Kind | Column names (any case, any `_` / `-`) | Replace with |
|---|---|---|
| identity | `name`, `first_name`, `last_name`, `full_name`, `username`, `display_name` | `faker.person.fullName()`, `user_<id>` |
| contact | `email`, `phone`, `mobile`, `address`, `street`, `city`, `zip`, `postcode` | `user_<id>@example.com`, `+1 555 01xx`, a fake address |
| birth and id numbers | `dob`, `birth*`, `ssn`, `national_id`, `passport`, `tax_id` | a random date in the same range, a fixed fake |
| money | `card*`, `pan`, `iban`, `account_number`, `routing` | `4242 4242 4242 4242`, a fake IBAN |
| secrets | `password*`, `*_hash`, `token`, `*_token`, `secret`, `api_key`, `session*`, `otp*` | a constant placeholder; one known hash for test logins |
| network | `ip`, `ip_address`, `user_agent`, `last_login_ip` | `192.0.2.<n>` (TEST-NET), one fixed user agent |
| free text | `notes`, `comment`, `message`, `body`, `description`, `bio`, any `text` or `jsonb` column | generated text of the same length |

Keep ids, foreign keys, timestamps, counts, amounts, enums and booleans: they carry the shape and are rarely personal.

## 3. Values by pattern

After the replacement, scan every remaining text value. Any of these is a finding:

- an email (`x@y.tld`), a phone number with a country code, an IPv4 or IPv6 address outside the documentation ranges
- a card number (13 to 19 digits that pass the Luhn check)
- a JWT (`eyJ….….…`), a `Bearer …` value, a known key prefix (`sk_live_`, `ghp_`, `xoxb-`, `AKIA`)
- a long run of mixed letters and digits (20 or more): a token or a session id

```sh
# A quick scan of a text export; any output is a finding
grep -EnoI '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.|sk_live_|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}' /tmp/export.csv | cut -c1-40 | head
```

Allow `@example.com`, `@example.org` and `@test` addresses only when you wrote them in step 2.

## 4. Load it, then check the database

Load into the box's own database, then run the same pattern checks in SQL over every text column (`information_schema.columns`
where `data_type` in `text`, `character varying`, `jsonb`, `json`). Report any match by table, column and kind, never by value.

## 5. Delete the raw file

`rm /tmp/export.csv` once it is loaded. The database is deleted with the box.

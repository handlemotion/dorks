# Prod-like data, sanitized

Use the session's masked database branch when one is configured. Require a fresh masked branch for candidate checks that depend on data shape.

- For synthetic data, use [aggregate shape and deterministic seeds](references/shape.md). Commit the generator.
- For a supplied export, keep it outside the repository and follow [the inspection procedure](references/sanitize.md) before use. If a check finds personal data or secrets, stop and report the column and kind. Leave values out of the report.
- For a managed copy, use the machine-setup skill to propose a build data source. Ask the owner for a read-only database URL through the secure form. The owner reviews the masking rules and the copy fails if required masking is missing.

Keep production credentials out of chat and logs. Keep exports, dumps and customer artifacts out of commits, even after scrubbing. Treat free text, JSON and blobs as personal until checked.

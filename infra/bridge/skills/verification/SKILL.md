# Verification

Call `verification_start` once for the candidate. Exercise the normal entry point through its URL and check the downstream result, such as a write persisting after reload. Share a screenshot for a visual change. Use `verification_update` as checks progress and cite requests, screenshots or telemetry in `verification_finish`. Report setup failures as blocked.

Set `requireMaskedData: true` when a migration, query plan or other result depends on production's data shape. Point outbound integrations at test instances in the startup recipe. The runner isolates the database and process environment but leaves outbound traffic available. Keep credentials and personal data out of evidence.

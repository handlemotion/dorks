# Error taxonomy

One typed error, `AppError`, shared by the companion, the dorks-cloud Worker, the bridge and the UIs. Source: `packages/shared/src/errors.ts`.

It is a TypeScript discriminated union on `code` (a union where one field tells you which variant you have), so a `switch (err.code)` is checked for completeness by the compiler. Every variant has a `message` that is safe to show users; some add fields (e.g. `rate_limited.retryAfterMs`).

| Group | Codes |
|---|---|
| Caller mistakes | `invalid`, `not_found`, `forbidden`, `limit`, `rate_limited` |
| Wrong state | `archived`, `deleting`, `conflict`, `sleeping` |
| Setup needed | `onboarding_incomplete`, `not_configured` |
| Bridge limits | `too_many_frames`, `event_too_large` |
| Upstream / internal | `github_error`, `timeout`, `turn_failed`, `failed` |

## Where it travels

- **Request errors**: the companion throws with `fail(code, message)` (`apps/server/src/app.ts`) and answers `{"error": AppError}` with a matching HTTP status (`apps/server/src/http/route.ts`, summarized in [architecture](architecture.md)); the Worker's session API answers the same shape (dorks-cloud `src/util.ts`). `@dorks/client` throws an `ApiError` whose `data` is the AppError, and `toAppError(e)` from `@dorks/shared` reads it back. Anything that is not an AppError becomes `failed` with a generic message, so internals never reach the UI.
- **Bridge rpc errors**: a failed rpc response carries `{"ok": false, "error": AppError}`, and `Transport.errorCode` returns its code.
- **Transcript errors**: the `error` event carries `error?: AppError` next to `message`. Build them with `errorEvent(appError)`. An event without `error` parses and renders from `message`.

`isRetryable(err)` and `isFatal(err)` hold the retry policy in one place.

## Adding a code

Add a variant to `appError`, then the compiler points at `isRetryable` (and any `switch`) that needs a decision.

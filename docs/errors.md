# Error taxonomy

Use the [shared AppError schema](../packages/shared/src/errors.ts) for expected failures. Error messages cross process boundaries and can be shown to the user. Put diagnostic detail in the originating service's logs. Older transcript events may only have a message, so keep that fallback when rendering.

The [companion routes](../apps/server/src/http/route.ts), [Worker](../apps/cloud/src/util.ts) and [client](../packages/client/src/http.ts) map the shared errors at the HTTP boundary. Use the shared retry and fatal predicates for changes to retry behavior.

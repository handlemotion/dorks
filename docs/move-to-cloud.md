# Move to cloud

A Mac's stored workspace (sessions, builds, automations and settings in its own database) moves into a Dorks Cloud organization
through the Worker's import API: an exporter opens an import, uploads a manifest, every session's events and every chat image, and
commits. The format is shared (`packages/shared/src/cloudExport.ts`), so the Worker validates exactly what an exporter builds.

No exporter ships in this repository: the Mac app's companion serves no `/api/cloud/move` or `/api/cloud/export`, though
`@dorks/client` still has `cloudMove` and `cloudStartMove` for them.

What moves: sessions with their transcripts and images, **builds** (definition and variables; the image is rebuilt in the cloud for a
build the owner had approved), automations (on their builds), MCP servers, skills, shared variables and settings. A **local** session
moves without its worktree: in the cloud its next message starts a sandbox from the pushed branch, so work that was never committed
and pushed stays on the Mac.

## The format (`packages/shared/src/cloudExport.ts`)

The [shared schemas](../packages/shared/src/cloudExport.ts) define the export. Session events must cover the entire sequence without gaps. Images are uploaded separately and required at commit.

Sealed values are bound to their organization, import, and secret name or purpose. The private key remains on the Worker and can be dropped after commit.

## The import API (dorks-cloud `src/runtime/importRoutes.ts`, `imports.ts`)

Better Auth session (`authorization: Bearer <session>`), the caller an `owner` or `admin` of the org (a member gets `403`, a
non-member `404`), on any plan. Errors are `{code, message}`.

| Call | Body | Answer |
|---|---|---|
| `POST /v1/orgs/:orgId/imports` | `importCreate`: `{format, version, source: {kind: "mac", macId}, counts: {sessions, events}}` | `201 importCreated`: `{importId, key: {kid, alg, jwk}, maxPartBytes, expiresAt}`. From `source.macId`: a **take-over** when the Mac is a server of the org, a **copy** when it is the caller's own Mac in their personal workspace and the org is another; any other Mac `403 forbidden`. An org that already runs in the cloud takes more imports (they merge) |
| `PUT …/imports/:id/manifest` | `exportManifest` (its `orgId`, `importId` must match) | `200`; may be sent again until the commit |
| `PUT …/imports/:id/sessions/:sessionId/events` | `exportEventsPart`: `{events}` (≤ `maxPartBytes`, ≤ 5000) | `200 {expectedSeq}`. Seqs already stored are skipped; a gap is `409 {code: "conflict", expectedSeq}` and the exporter resumes there. A part over `maxPartBytes`: `413` |
| `PUT …/imports/:id/images/:imageId` | `exportImageData`: `{mime, data}` (base64), for an image the manifest lists | `200`; served afterwards at the org's image URL under the same id |
| `GET …/imports/:id` | | `{status: "open" \| "committed", sessions: {<id>: {nextSeq}}}` |
| `POST …/imports/:id/commit` | `{}` | `200 importCommitted`: `{runtime: "cloud", kind: "takeover" \| "copy", sessions, events, builds, automations, mcpServers, skills, variables, images, skipped: [{what, name, why}], reenter, macRemoved}`, after it checked every session has `count` events, opened the secrets and wrote the org (D1 rows, s2 `events` streams in seq order, org secrets, builds with their variables re-sealed and approved images rebuilt, automations with fresh schedules). Names the org already has (variables, MCP servers, skills) stay and come back in `skipped`. A team taken over loses its Mac (`macRemoved: true`); the personal workspace keeps it, and a copy leaves the Mac where it is. `GET /v1/orgs` then lists the org with `runtime: "cloud"` and the app runs it on the Worker. `409 {missing: [{sessionId, nextSeq}], missingImages}` if events or images are missing. Idempotent in effect: a commit retried after a lost answer finds the import `committed` (`GET`) |

An import that is never committed changes nothing and expires (`expiresAt`).

# Connect flows

A dork can connect a provider for the owner without the credential ever passing through the chat or a model. The flow runs on the owner's own Mac, in the
Dorks desktop app, and saves what it makes straight into Settings › Connections of a workspace. The dork (or the Connections page) only starts it and reads
where it is: "Waiting for you to approve Namespace in your browser". The owner approves in the browser; nothing else is asked of them.

| Provider | What the Mac does | What the owner does |
| --- | --- | --- |
| `namespace` (Mac workers) | installs `nsc` when it is missing (Homebrew, else Namespace's installer), runs `nsc login`, runs `nsc token create` with the [instance grant](mac-workers.md#namespace-token), saves the token and the region (`us` unless asked) to `NAMESPACE_TOKEN` and `NAMESPACE_REGION` | approves the Namespace sign-in in the browser that opens |
| `runcloud` (iOS simulators) | opens the Run Cloud dashboard in the browser, then waits until the workspace holds a key | creates an API key there and pastes it into the field under Settings › Connections › iOS Simulators |

Run Cloud has no CLI or OAuth for a key, so its key is created by the owner. The paste field is in the app; it never goes through the chat.

## How it runs

1. **Start.** A dork calls `connect {provider, region?}` (`dork` crew tool and the Pi brain's `tools.connect`: `apps/cloud/src/runtime/crew.ts`
   `connect`); the Connections dialog's **Connect from your Mac** button calls `POST /v1/orgs/:org/api/connect/:provider` (`settings.ts`). Both use
   `runtime/connect.ts`: it finds the reader's connected Mac (`connectedMac`, the same presence `build_list` reports as `local`) and asks it,
   through the relay as the Mac's owner, `POST /api/connect` with the workspace id. No Mac connected: 412 and a one-line "open Dorks on your Mac".
2. **Run.** The Mac (`apps/server/src/services/connect.ts`) runs the steps in the owner's login shell, without the server's own variables, and
   keeps one flow per provider and workspace (asking again returns it). It answers at once with `{id, provider, status, step}`:
   `running`, `waiting` (on the owner), `done` or `failed`. Its answers never carry the credential, and an error is cut to one line with the
   token removed.
3. **Save.** The Mac sends the credential to `PUT /v1/orgs/:org/api/settings` as the signed-in owner (the same session the app already holds), so
   the Worker checks it with one cheap provider call and seals it as the org secret, as when it is pasted. Only an owner or admin of the workspace
   can save it.
4. **Follow.** `connect {flowId}` (or the dialog, every 2 seconds) reads the flow. A dork that finds it waiting tells the owner in one line
   and ends its turn.

The relay admits exactly `POST /api/connect` and `GET /api/connect/:id`, from the computer's owner only (`remoteLocalAllowed` in
`services/team.ts`). The credential travels Mac → Worker over the owner's own session and is never in the relay's path back to the Worker.

A Dorks app from before connect flows (older than 0.52.0) is connected but refuses these paths, as its relay refuses any path it does not
know ("Not available from here"). `runtime/connect.ts` turns that into a 412 that names the version the app needs (`DESKTOP_TOO_OLD`), so
the dork can tell the owner to update, or that the version is not released yet.

## Not here

Boat has its own sign-in ([Boat connect](cloud.md)); Claude Code, Codex and Antigravity use their own CLI logins ([model credentials](model-credentials.md)).

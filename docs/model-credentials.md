# Model credentials

A dork thinks with its owner's own model. Each member connects one credential for their dorks, from chat, and pays the provider
directly. Dorks never runs a dork's brain on a team's, or Dorks' own, credential, and never on a Claude or ChatGPT plan token: the
providers' terms don't allow a hosted app to use those ([research](research/dork-architecture-2026.md#1-the-brain-runtimes-and-per-user-subscriptions)).

## Runtime and provider

A dork has two separate settings:

- **Brain runtime**: where its loop runs. Today that is always Pi Durable in the Worker's `DorkBrain` Durable Object
  (`apps/cloud/src/runtime/brain.ts`, `provider = "pi"` on the session).
- **Model provider**: whose model that loop calls. This is the member's active credential (`packages/shared/src/modelProviders.ts`):

| Provider | Connected with | Model |
|---|---|---|
| Anthropic | API key (`sk-ant-…`), from platform.claude.com. Max and Ultra plans include API credits. | `claude-opus-5-5` |
| OpenRouter | Sign in with OpenRouter (OAuth with PKCE). OpenRouter makes a key that bills the member's own credits. | `anthropic/claude-opus-5.5` |
| xAI | API key (`xai-…`) | `grok-4.7` |
| Google | Gemini API key | `gemini-3.1-pro-preview` |
| ChatGPT | *Slot kept* (`PENDING_MODEL_PROVIDERS`): Sign in with ChatGPT, once OpenAI approves it for hosted apps | |

Workers are a different case. A worker's agent (Claude Code, Codex, Antigravity, Devin) signs in on its own (`agentAccounts.ts`) and
never uses these credentials.

## Connecting from chat

A dork that has no credential still accepts messages. It holds each one and replies once with the **Connect a model** card: a
platform-custody secure input (`runtime_input_requests.custody = 'model_credential'`, see [secure-inputs.md](secure-inputs.md)). The
card has one masked field for each key provider and a **Sign in with OpenRouter** button (`link` on the `input_request`). Any one of
these is enough.

- **A key:** `answerInput` hands the value to `modelCredentialAnswered`. It checks the key's prefix and asks the provider (a 401 or 403
  means the key is refused, and the form stays open), then saves it. Only the member the dork works for (`account_user_id`, else its
  starter) can answer, because the key bills them.
- **OpenRouter:** the button links to `openrouter.ai/auth` with an S256 code challenge. The callback is
  `/oauth/openrouter/callback/<state>`. The state is random, single use and in `model_oauth_states`, and it names the member, the dork
  and the card. The callback trades the code and verifier for the member's key (`POST /api/v1/auth/keys`) and marks the card as
  provided.

Either way, the brain is woken (`DorkBrain.resume`) and the held messages run in order, each as its own turn.

## Storage

Credentials live in `user_model_credentials` (migration 0063), one row per member and provider. Each row is sealed under a key derived
for the member (`sealOrg(env, "user:<id>", "model-credential|<provider>")`). They are deliberately not org secrets, which boxes receive
as environment variables. Values never reach the model, the transcript or any box. The most recently connected credential is the
active one, and `brain.ts` points Pi at it (`setModel`) before each run. pi-ai asks for the key by its env name (`ANTHROPIC_API_KEY`,
`OPENROUTER_API_KEY`, `XAI_API_KEY`, `GEMINI_API_KEY`) and gets only the member's active one.

## Testing

- `apps/cloud/test/runtime/model-credentials.test.ts` covers the card, key checks, the OpenRouter callback (PKCE, single use, expiry)
  and `answerInput`.
- `apps/cloud/scripts/pi-brain-e2e.mjs` runs a real Worker against real s2 with the scripted model. It covers the card on the first
  message, refusals, connecting, the held messages answering in order, and the rest of the brain's lifecycle. With
  `PI_BRAIN_MODEL=scripted` the provider check is skipped, but the credential is still required.
- The web card: `/#/dev/chat?look=messages&connect=1`.

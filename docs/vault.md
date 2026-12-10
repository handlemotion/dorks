# Vault: logins, keys and cards agents ask to use

The vault keeps an org's credentials so agents can use them without anyone pasting them again. Items are sealed at rest and agents
never read them. Every use needs a person's Allow in the chat.

## Two levels

- **Team vault** (`shared`): every member sees the item (its title and kind, never its value), and an agent in any member's worker
  can ask to use it. Any member can add one. Changing or deleting one is for its creator or an owner or admin of the org.
- **My vault** (`personal`): only its owner sees the item. Only the owner's own workers can ask for it, and only the owner can allow it.

## Kinds

| Kind     | Fields                                | References once allowed                      |
| -------- | ------------------------------------- | -------------------------------------------- |
| `secret` | `value`                               | {{secret:NAME}}                              |
| `login`  | `username`, `password` (+ sign-in URL) | {{secret:NAME_username}}, {{secret:NAME_password}} |
| `card`   | `holder`, `number`, `expiry`, `cvc`     | {{secret:NAME_number}} and so on              |
| `note`   | `text`                                | {{secret:NAME_text}}                         |

An item saved from a secure input keeps the request's own fields when they fit no kind (`vaultFromInput` in
[shared vault](../packages/shared/src/vault.ts)).

## Storage

`vault_items` in D1 (migration `0058_vault.sql`). An item's values are one JSON object sealed with the org's key
([secrets](../apps/cloud/src/runtime/secrets.ts) `sealOrg`). The additional data is the item's id and owner, so a row copied to another
item, another member or the other scope does not decrypt. Listing reads metadata only, one indexed query, and never decrypts.
Values are decrypted only when a person allows a use or a save. They never come back through the UI API: an edit replaces values, and
an empty field keeps the old value.

## Agents ([dorks MCP server](../infra/bridge/src/mcp.ts), bridge op `vault`)

- `vault_list`: names, titles, kinds, scopes, sites and references, with no prompt. The worker sees the team vault and the personal
  vault of the member who started it.
- `vault_use {items, reason}`: an Allow / Deny card. Allow copies the items' values into the worker's secure inputs
  (`runtime_input_values`, sealed per worker). From there they work exactly like a value the owner typed
  ([secure inputs](secure-inputs.md)): filled in by the PreToolUse hook, scrubbed from output, never in the model's context. Claude
  Code, Codex and OpenCode workers, and dorks (below); Antigravity and Devin are refused.
- `vault_save {title, kind, scope?, fields: {key: input name}}`: saves values the worker already holds under their input names. The
  agent never sees them. Only what a person typed into a secure input can be saved: a value that came from the vault (so a personal
  item cannot be moved to the team vault) and a one-time code are refused, when asked and again on Allow. The card shows which value
  fills each field. A name already used in that vault replaces that item, and the card then says **replace** with the item's current
  title.
- `vault_delete {item, reason}`.
- `vault_wait {requestId}`.

Nothing is ever allowed for later: each use, save and delete gets its own card. A card expires after 30 minutes. One request waits at a
time per worker. An Allow keeps the request pending until what it allowed has run, then publishes the outcome; one that never
finishes (the Worker died) fails after a minute.

**Who answers:** the member who started the worker, or an owner or admin of the org. A card naming a personal item can be answered
only by that item's owner. A save over, or a delete of, a shared item needs its creator or an owner or admin.

## Agents without hooks

- **Codex and OpenCode** have no PreToolUse hook, so their own shell never fills a reference in. Their dorks MCP server lists one more
  tool, `secret_run {command, cwd?, timeoutSeconds?}` (listed for those agents only, from the bridge's `crew.role` answer). The bridge
  (`secret.run` in [inputs.ts](../infra/bridge/src/inputs.ts)) runs the command in bash as the agent's user, in its working directory
  and environment, with each reference turned into a `${DORKS_SECRET_NAME}` variable whose value sits in the child's environment only,
  never on its command line. stdout and stderr are collected apart, scrubbed like any tool output, and the end of each is returned.
  Codex runs it without asking again (`approval_mode = "approve"`): the person already allowed the use on its card.
- **What every tool returns** reaches their model scrubbed, as Claude Code's PostToolUse does: a value a command wrote to a file and
  the agent's own tools read back is `[redacted]`. Codex runs the bridge's PostToolUse hook (`dorks hook codex-post-tool-use`, from
  `codexAppServerArgs` in [codex.ts](../infra/bridge/src/codex.ts)) on every tool; its `{decision: "block", reason}` answer replaces
  the output the model reads. Codex runs only trusted hooks, so each thread trusts this one by its hash (`hooks.state` from
  `hooks/list`, `codexHookTrust`), never a hook from the repo or the owner's config. OpenCode loads the bridge's plugin
  (`openCodePlugin` in [opencode.ts](../infra/bridge/src/opencode.ts)), whose `tool.execute.after` sends the output to `secret.scrub`;
  when the bridge does not answer, the output is withheld.
- **Dorks** (pi, [brainTools.ts](../apps/cloud/src/runtime/brainTools.ts)) get `vault_list`, `vault_use`, `vault_wait`,
  `input_request` and `input_wait` as functions of their codemode scripts, with the same cards. An allowed value is used only in
  `secret_fetch {url, method?, headers?, body?}`: the brain (not the script) fills the references into an HTTPS request, does not
  follow redirects, and returns the answer with every value the dork holds as `[redacted]`. A value goes only to the sites tied to
  it: a vault item's saved web address, plus the hosts the dork named in `vault_use {hosts}`, all shown on the card the owner
  allows; for `input_request` the dork must name them (`hosts`, 1 to 5), shown on the form. A site is a host's registrable domain
  (eTLD+1 by the public suffix list, private section included, [secretSites.ts](../apps/cloud/src/runtime/secretSites.ts)), so
  `dashboard.stripe.com` shows as and allows `stripe.com` and every subdomain, `api.stripe.com` too. A tenant of a shared suffix
  stays its own site (`foo.github.io` does not allow `bar.github.io`; the same for `vercel.app`, `workers.dev`), and a host
  that is itself a public suffix, or an IP, allows only that exact host. A request to any other
  host is refused before anything is sent (kept per value in `runtime_input_values.hosts`). An item with no web address needs
  `hosts`. A call asks once: a rerun after an eviction waits on the card it already showed.

What a command or request does with a value is still up to it (see below): a Codex command can send a value anywhere its network
reaches. The transcript is scrubbed either way.

## Secure inputs save to the vault

The secure-input form has **Save to: My vault / Team vault / Don't save** (default: My vault). With a vault chosen, the values just
provided also become an item (`answerInput` → `saveInputToVault`). The kind is inferred from the fields: a lone secret is a
`secret`, a name plus a password is a `login`, a card number with its CVC is a `card`. One-time codes are never kept.

## UI

Settings › Vault (cloud workspaces) lists both levels, by kind, and has add, edit and delete. The chat card is
[VaultRequest](../apps/web/src/components/VaultRequest.tsx).

## What it does not protect against

Everything in [secure inputs](secure-inputs.md#what-it-does-not-protect-against) applies once a use is allowed. The Worker holds the
key-encryption key (`ORG_SECRETS_KEK`), as it does for org secrets, so the vault protects against a leaked database, not a compromised
Worker. The KEK has one version: rotating it is not supported yet (every org secret, secure input and vault item would need
re-sealing).

A worker's transcript is visible to the team, so a `vault_list` there shows the starter's personal item titles (never values).

## Hardening

- **Revocation:** deleting an item, changing its values, replacing it with a save, or its owner leaving the team deletes every
  worker copy an allowed use made. The bridge treats the backend's values as the whole set and re-reads them at most 30 seconds
  before a tool uses one, so a revoked value stops working within that; its forms stay masked in output.
- **Members who leave:** their personal items are deleted (`afterRemoveMember`), and until then no worker or check reaches them
  (`personalOwner`, `performUse`).
- **Where values go:** a secret reference is filled into commands and files only. It is refused in tools whose input goes to a model or
  a person (subagents, web search and fetch, to-dos, plans, questions).
- **Masking:** besides each value's encodings, a login's `user:password` in base64 (a Basic auth header) and a card number with or
  without spaces and dashes.
- **Limits:** 500 items per team; vault API responses are `Cache-Control: no-store`; a server without the KEK never says so on a card.

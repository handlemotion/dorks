# Vault: logins, keys and cards agents ask to use

The vault keeps an org's credentials so agents can use them without anyone pasting them again. Items are sealed at rest and agents
never read them. Every use needs a person's Allow in the chat.

## Two levels

- **Team vault** (`shared`): every member sees the item (its title and kind, never its value), and an agent in any member's session
  can ask to use it. Any member can add one. Changing or deleting one is for its creator or an owner or admin of the org.
- **My vault** (`personal`): only its owner sees the item. Only the owner's own sessions can ask for it, and only the owner can allow it.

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

- `vault_list`: names, titles, kinds, scopes, sites and references, with no prompt. The session sees the team vault and the personal
  vault of the member who started it.
- `vault_use {items, reason}`: an Allow / Deny card. Allow copies the items' values into the session's secure inputs
  (`runtime_input_values`, sealed per session). From there they work exactly like a value the owner typed
  ([secure inputs](secure-inputs.md)): filled in by the PreToolUse hook, scrubbed from output, never in the model's context. Claude
  Code agents only.
- `vault_save {title, kind, scope?, fields: {key: input name}}`: saves values the session already holds under their input names. The
  agent never sees them. A name already used in that vault replaces that item.
- `vault_delete {item, reason}`.
- `vault_wait {requestId}`.

Nothing is ever allowed for later: each use, save and delete gets its own card. A card expires after 30 minutes. One request waits at a
time per session.

**Who answers:** the member who started the session, or an owner or admin of the org. A card naming a personal item can be answered
only by that item's owner. A save over, or a delete of, a shared item needs its creator or an owner or admin.

## Secure inputs save to the vault

The secure-input form has **Save to: My vault / Team vault / Don't save** (default: My vault). With a vault chosen, the values just
provided also become an item (`answerInput` → `saveInputToVault`). The kind is inferred from the fields: a lone secret is a
`secret`, a name plus a password is a `login`, a card number with its CVC is a `card`. One-time codes are never kept.

## UI

Settings › Vault (cloud workspaces) lists both levels with a kind filter, and has add, edit and delete. The chat card is
[VaultRequest](../apps/web/src/components/VaultRequest.tsx).

## What it does not protect against

Everything in [secure inputs](secure-inputs.md#what-it-does-not-protect-against) applies once a use is allowed. The Worker holds the
key-encryption key (`ORG_SECRETS_KEK`), as it does for org secrets, so the vault protects against a leaked database, not a compromised
Worker. Personal items of a member who leaves the org stay until the org is deleted. Nobody can reach them through the API, because
listing and every check need membership.

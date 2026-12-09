import { z } from "zod";
import { INPUT_NAME, type InputField } from "./inputs.ts";

// The vault (docs/vault.md): an org's logins, secrets and cards, sealed under the org's key, at two levels: shared with the org, or
// personal to one member. An agent never reads an item. It lists them (names and kinds only) and asks to use one: the chat shows an
// Allow / Deny card every time, and an allowed item's fields become this session's secure inputs, used as {{secret:NAME}} like any value
// the owner typed (docs/secure-inputs.md). Saving or deleting an item from an agent asks the same way.

/** What an item is: one value (an API key, a token), a login, a payment card, or a private note. */
export const vaultKind = z.enum(["secret", "login", "card", "note"]);
export type VaultKind = z.infer<typeof vaultKind>;
export const VAULT_KINDS = vaultKind.options;

/** Shared: every member of the org sees it and may let an agent use it. Personal: only its owner. */
export const vaultScope = z.enum(["personal", "shared"]);
export type VaultScope = z.infer<typeof vaultScope>;

/** An item's name: what its references start with ({{secret:stripe_password}}). Unique per scope (the org's, or one member's). */
export const VAULT_NAME = /^[a-z][a-z0-9_]{0,31}$/;
/** A field's key: the end of its reference. */
export const VAULT_FIELD_KEY = /^[A-Za-z][A-Za-z0-9_]{0,30}$/;
export const MAX_VAULT_FIELDS = 8;
export const MAX_VAULT_VALUE = 8 * 1024;
export const MAX_VAULT_TITLE = 80;
/** At most this many items in one agent request. */
export const MAX_VAULT_USE = 8;
/** Items per team, personal and shared together: the vault is for credentials, not bulk data. */
export const MAX_VAULT_ITEMS = 500;

export const vaultField = z.object({
  key: z.string().regex(VAULT_FIELD_KEY),
  label: z.string().min(1).max(80),
  /** How it is typed and shown: `secret` is masked. Never `otp`: a one-time code is not kept. */
  kind: z.enum(["text", "email", "secret"]),
  optional: z.boolean().optional(),
});
export type VaultField = z.infer<typeof vaultField>;

/** The fields each kind has when made by hand (Settings › Vault). An item saved from a secure input keeps the fields it was asked with. */
export const VAULT_TEMPLATES: Record<VaultKind, VaultField[]> = {
  secret: [{ key: "value", label: "Value", kind: "secret" }],
  login: [
    { key: "username", label: "Username or email", kind: "text" },
    { key: "password", label: "Password", kind: "secret" },
  ],
  card: [
    { key: "holder", label: "Name on card", kind: "text", optional: true },
    { key: "number", label: "Card number", kind: "secret" },
    { key: "expiry", label: "Expiry (MM/YY)", kind: "text" },
    { key: "cvc", label: "Security code", kind: "secret" },
  ],
  note: [{ key: "text", label: "Note", kind: "secret" }],
};

export const VAULT_KIND_LABEL: Record<VaultKind, string> = { secret: "Secret", login: "Login", card: "Card", note: "Note" };

/**
 * The reference name of one field of an item: `<item>_<field>`, or the item's name alone for a one-value secret ({{secret:openai}}).
 * Always a valid secure-input name (INPUT_NAME), so the bridge's hooks fill it in as they do a typed value.
 */
export const vaultRef = (item: string, key: string, kind?: VaultKind) => (kind === "secret" && key === "value" ? item : `${item}_${key}`);

/** Every reference an item gives a session that may use it, in field order. */
export const vaultRefs = (item: { name: string; kind: VaultKind; fields: Pick<VaultField, "key">[] }) =>
  item.fields.map((f) => vaultRef(item.name, f.key, item.kind)).filter((n) => INPUT_NAME.test(n));

/** A name from a title: "Stripe (live) login" → "stripe_live_login". */
export function vaultNameFrom(title: string): string {
  const slug = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 32)
    .replace(/_+$/, "");
  const name = /^[a-z]/.test(slug) ? slug : `item_${slug}`.slice(0, 32).replace(/_+$/, "");
  return VAULT_NAME.test(name) ? name : "item";
}

/** The first free name: `name`, then `name_2`, `name_3`… */
export function freeVaultName(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name)) return name;
  for (let i = 2; ; i++) {
    const n = `${name.slice(0, 32 - String(i).length - 1).replace(/_+$/, "")}_${i}`;
    if (!taken.has(n)) return n;
  }
}

/**
 * What a secure input becomes in the vault (the owner chose "Save to vault" on the form): its kind and fields, from the fields the
 * owner filled in. One-time codes are never kept. A lone secret is a `secret`; a name plus a secret is a `login`; a card number
 * with its security code is a `card`. Anything else is a `secret` with the request's own fields. Null when nothing is worth keeping.
 */
export function vaultFromInput(fields: InputField[], filled: ReadonlySet<string>): { kind: VaultKind; fields: Array<VaultField & { from: string }> } | null {
  const kept = fields.filter((f) => f.kind !== "otp" && filled.has(f.name));
  if (!kept.length) return null;
  const secrets = kept.filter((f) => f.kind === "secret");
  const plain = kept.filter((f) => f.kind !== "secret");
  const looks = (f: InputField, re: RegExp) => re.test(f.name) || re.test(f.label);
  const cvc = kept.find((f) => looks(f, /cvc|cvv|security.?code/i));
  const number = kept.find((f) => f !== cvc && f.kind === "secret" && looks(f, /card|number|pan/i));
  if (number && cvc) {
    const expiry = kept.find((f) => f !== number && f !== cvc && looks(f, /exp/i));
    const holder = kept.find((f) => f !== number && f !== cvc && f !== expiry && looks(f, /name|holder/i));
    const [tHolder, tNumber, tExpiry, tCvc] = VAULT_TEMPLATES.card as [VaultField, VaultField, VaultField, VaultField];
    const map: Array<[InputField | undefined, VaultField]> = [
      [holder, tHolder],
      [number, tNumber],
      [expiry, tExpiry],
      [cvc, tCvc],
    ];
    return { kind: "card", fields: map.flatMap(([f, t]) => (f ? [{ key: t.key, label: t.label, kind: t.kind, from: f.name }] : [])) };
  }
  if (kept.length === 1 && secrets.length === 1) return { kind: "secret", fields: [{ key: "value", label: "Value", kind: "secret", from: secrets[0]!.name }] };
  if (secrets.length === 1 && plain.length === 1) {
    return {
      kind: "login",
      fields: [
        { key: "username", label: "Username or email", kind: plain[0]!.kind === "email" ? "email" : "text", from: plain[0]!.name },
        { key: "password", label: "Password", kind: "secret", from: secrets[0]!.name },
      ],
    };
  }
  // Field keys are capped at 31 characters: names that share their first 31 get a numbered key, so no value is dropped.
  const taken = new Set<string>();
  const keyFor = (name: string) => {
    let key = name.slice(0, 31);
    for (let i = 2; taken.has(key); i++) key = `${name.slice(0, 31 - String(i).length - 1).replace(/_+$/, "")}_${i}`;
    taken.add(key);
    return key;
  };
  return {
    kind: "secret",
    fields: kept.slice(0, MAX_VAULT_FIELDS).map((f) => ({ key: keyFor(f.name), label: f.label, kind: f.kind as VaultField["kind"], from: f.name })),
  };
}

/** One item as the API shows it: never a value. */
export const vaultItemView = z.object({
  id: z.string(),
  name: z.string(),
  title: z.string(),
  kind: vaultKind,
  scope: vaultScope,
  /** A login's site: where the agent uses it. */
  url: z.string().nullable(),
  fields: z.array(vaultField),
  /** The references a session gets once it may use the item. */
  refs: z.array(z.string()),
  createdBy: z.string().nullable(),
  updatedAt: z.number(),
  lastUsedAt: z.number().nullable(),
  /** The reader may change or delete it: its owner, or for a shared item its creator or an owner or admin of the org. */
  canEdit: z.boolean(),
});
export type VaultItemView = z.infer<typeof vaultItemView>;

/** What an agent asked of the vault: to use items in this session, to save one from this session's values, or to delete one. */
export const vaultAction = z.enum(["use", "save", "delete"]);
export type VaultAction = z.infer<typeof vaultAction>;

/** An item as a request card names it. */
export const vaultRequestItem = z.object({
  name: z.string(),
  title: z.string(),
  kind: vaultKind,
  scope: vaultScope,
  /** A save under the name of an item that exists: Allow replaces it (title is the item's current one). */
  replaces: z.boolean().optional(),
  /** A save's fields, each with the session value that fills it ("password ← page_password"), so the person sees what goes in. */
  sources: z
    .array(z.object({ key: z.string(), from: z.string() }))
    .max(8)
    .optional(),
});
export type VaultRequestItem = z.infer<typeof vaultRequestItem>;

/** How a request ended. `failed`: allowed, but the vault could not do it (the item was gone, a name was taken). */
export const vaultRequestStatus = z.enum(["pending", "allowed", "denied", "expired", "failed"]);
export type VaultRequestStatus = z.infer<typeof vaultRequestStatus>;

/** The form's "Save to vault" choice on a secure input. */
export const inputSaveChoice = z.object({ scope: vaultScope, title: z.string().max(MAX_VAULT_TITLE).optional() });
export type InputSaveChoice = z.infer<typeof inputSaveChoice>;

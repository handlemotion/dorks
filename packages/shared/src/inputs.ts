import { z } from "zod";

// Secure inputs (docs/secure-inputs.md): an agent asks the owner for values it must use but should never read (a login, a password, a
// one-time code, an API key). The owner types them into a card in the chat; the agent only ever holds a reference, `{{secret:NAME}}`,
// which the bridge swaps for the value right before a tool runs and scrubs from everything the tool returns.

/** How a field is typed in the card: plain text, an email address, a masked secret, or a one-time code. The agent sees none of them. */
export const inputFieldKind = z.enum(["text", "email", "secret", "otp"]);
export type InputFieldKind = z.infer<typeof inputFieldKind>;

/** A value's name: what the agent writes in `{{secret:NAME}}`. Unique in a session; asking again under the same name replaces the value. */
export const INPUT_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
export const MAX_INPUT_FIELDS = 8;
export const MAX_INPUT_VALUE = 8 * 1024;

export const inputField = z.object({
  name: z.string().regex(INPUT_NAME),
  label: z.string().min(1).max(80),
  kind: inputFieldKind,
  /** A short hint under the field, e.g. "Dashboard > API tokens, with Zone:Edit". */
  description: z.string().max(200).optional(),
  /** The page where the owner gets the value (e.g. the provider's API tokens page), shown as a link by its host. https only. */
  url: z
    .string()
    .max(500)
    .url()
    .refine((u) => u.startsWith("https://"), "url must be https")
    .optional(),
  optional: z.boolean().optional(),
});
export type InputField = z.infer<typeof inputField>;

/** A sign-in button on a platform's input card that answers it another way (an OAuth sign-in in a new tab). https only. */
export const inputLink = z.object({
  label: z.string().min(1).max(40),
  url: z
    .string()
    .max(2000)
    .url()
    .refine((u) => u.startsWith("https://"), "url must be https"),
});
export type InputLink = z.infer<typeof inputLink>;

/** `{{secret:NAME}}` anywhere in a tool's input. */
export const SECRET_REF = /\{\{secret:([A-Za-z][A-Za-z0-9_]{0,63})\}\}/g;
export const secretRef = (name: string) => `{{secret:${name}}}`;

// ---- hiding values in output (docs/secure-inputs.md): the bridge scrubs tool output and the transcript; a pi dork's brain its fetches.

/** Shorter values would shred ordinary output; a 4-digit code is the shortest worth hiding. */
const MIN_SCRUB = 4;
const base64 = (s: string) => {
  let bin = "";
  for (const b of new TextEncoder().encode(s)) bin += String.fromCharCode(b);
  return btoa(bin);
};

/** The forms a value commonly takes in output: as typed, base64 (a Basic auth header), base64url, URL-encoded, JSON-escaped. */
export function secretVariants(value: string): string[] {
  const b64 = base64(value);
  const all = [value, b64, b64.replace(/=+$/, ""), b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""), encodeURIComponent(value), JSON.stringify(value).slice(1, -1)];
  return [...new Set(all)].filter((v) => v.length >= MIN_SCRUB);
}

/**
 * Every form to hide for a set of values, longest first (so a value containing another is masked whole): each value's variants, plus
 * what values become together. A login's `<item>_username` and `<item>_password` make a Basic auth header (base64 of
 * "user:password"), and a card number shows up with or without its spaces and dashes.
 */
export function secretMasks(values: ReadonlyMap<string, string>): string[] {
  const out = new Set<string>();
  for (const [name, v] of values) {
    for (const m of secretVariants(v)) out.add(m);
    if (/^[\d -]{12,}$/.test(v)) {
      const digits = v.replace(/\D/g, "");
      for (const m of [digits, digits.replace(/(\d{4})(?=\d)/g, "$1 "), digits.replace(/(\d{4})(?=\d)/g, "$1-")]) for (const x of secretVariants(m)) out.add(x);
    }
    const user = /^(.+)_username$/.exec(name);
    const password = user ? values.get(`${user[1]}_password`) : undefined;
    if (password) for (const m of secretVariants(`${v}:${password}`)) out.add(m);
  }
  return [...out].sort((a, b) => b.length - a.length);
}

/** `text` with every mask (secretMasks) replaced by [redacted]. */
export function scrubSecrets(text: string, masks: readonly string[]): string {
  let out = text;
  for (const m of masks) if (out.includes(m)) out = out.split(m).join("[redacted]");
  return out;
}

// ---- where a pi dork may send a value (docs/vault.md): only to the hosts tied to it, each with its subdomains.

/** A host a value may go to: dot-separated labels of lowercase letters, digits and dashes, ending in a name (no IP address, no localhost). */
export const HOST_NAME = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
export const MAX_SECRET_HOSTS = 5;

/** The host an item saved with `url` belongs to: the URL's host without a leading www. Null for none, or one that is not a name. */
export function hostOfUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    return HOST_NAME.test(host) ? host : null;
  } catch {
    return null;
  }
}

/** `host` is one of `allowed` or a subdomain of one. */
export function hostAllowed(host: string, allowed: readonly string[]): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  return allowed.some((a) => h === a || h.endsWith(`.${a}`));
}

/** The hosts an agent named (each a host name, or a URL to take the host of), lowercased and deduplicated. Throws on a bad one. */
export function parseHosts(v: unknown): string[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > MAX_SECRET_HOSTS) throw new Error(`hosts must list at most ${MAX_SECRET_HOSTS} host names, e.g. ["api.stripe.com"].`);
  const out = v.map((h) => {
    const raw = typeof h === "string" ? h.trim().toLowerCase() : "";
    const host = raw.includes("/") ? (hostOfUrl(raw) ?? "") : raw.replace(/\.$/, "");
    if (!HOST_NAME.test(host)) throw new Error(`${typeof h === "string" ? h : "That"} is not a host name: write one like api.stripe.com.`);
    return host;
  });
  return [...new Set(out)];
}

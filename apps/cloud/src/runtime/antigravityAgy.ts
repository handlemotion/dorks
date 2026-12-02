// The parts of the Antigravity sign-in (src/runtime/antigravity.ts) that only read agy's output and the person's paste: no
// bindings, so test/runtime/antigravity.test.ts runs them under node --test.

/** A model slug as `agy models` lists it (`gemini-4-neon-high`); the effort is part of the slug. */
export const AGY_SLUG = /^[a-zA-Z0-9._:-]{1,64}$/;

export class AntigravityError extends Error {
  readonly status: 400 | 403 | 409 | 502 | 503;
  readonly code: string;
  constructor(status: 400 | 403 | 409 | 502 | 503, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** `agy models`: `<slug>\t<label>` per line when piped. */
export function parseAgyModels(out: string): { model: string; name: string }[] {
  const models: { model: string; name: string }[] = [];
  for (const line of out.split("\n")) {
    const m = /^\s*(\S+)(?:\t+|\s{2,})(\S.*?)\s*$/.exec(line);
    if (m && AGY_SLUG.test(m[1]!) && !models.some((x) => x.model === m[1])) models.push({ model: m[1]!, name: m[2]!.slice(0, 80) });
  }
  return models.slice(0, 100);
}

/** The address the browser ended on must be agy's own listener for this sign-in (port, path, state) with Google's code. */
export function checkCallback(signInUrl: string, pasted: string): string {
  let at: URL;
  const text = pasted.trim();
  try {
    // Some address bars copy without the scheme (`localhost:40185/auth/callback?…`).
    at = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `http://${text}`);
  } catch {
    throw new AntigravityError(400, "invalid", "Paste the whole address from the browser’s address bar.");
  }
  const consent = new URL(signInUrl);
  const redirect = new URL(consent.searchParams.get("redirect_uri") ?? "http://invalid");
  const state = consent.searchParams.get("state");
  if (
    at.protocol !== "http:" ||
    !["localhost", "127.0.0.1"].includes(at.hostname) ||
    at.port !== redirect.port ||
    at.pathname !== redirect.pathname ||
    !at.searchParams.get("code") ||
    (state !== null && at.searchParams.get("state") !== state)
  )
    throw new AntigravityError(400, "invalid", "That isn’t the address the Google sign-in ended on.");
  if (at.searchParams.get("error")) throw new AntigravityError(400, "invalid", "Google did not approve the sign-in. Press Try again.");
  return `http://localhost:${redirect.port}${at.pathname}${at.search}`;
}

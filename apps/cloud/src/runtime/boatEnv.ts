// No Worker imports: scripts/cloud-snapshot.mjs bundles this for Node too.

/**
 * Sandboxes on cloud credit are created in the org's Boat environment: its scoped key is refused anywhere else
 * (docs/cloud-credit.md). Core's driver creates with `noEnv` unless given an environment it checks for a Codex sign-in profile,
 * which a locked credit environment is not, so the create body gets the environment here. Every other call passes as is.
 */
export const inEnvironment =
  (environment: string, base: typeof fetch = fetch): typeof fetch =>
  async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (init?.method === "POST" && /\/sandboxes$/.test(new URL(url).pathname) && typeof init.body === "string") {
      const { noEnv: _noEnv, ...body } = JSON.parse(init.body) as Record<string, unknown>;
      return base(input, { ...init, body: JSON.stringify({ ...body, environment, noEnv: false }) });
    }
    return base(input, init);
  };

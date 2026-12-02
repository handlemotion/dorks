import { personalOwner } from "../github/member";
import type { RuntimeEnv } from "./env";
import { getSecret } from "./secrets";

/** Devin CLI's account login belongs to the individual who signed in. */
export const DEVIN_CREDENTIALS = "DEVIN_CREDENTIALS_TOML";

export async function devinCredentials(env: RuntimeEnv, orgId: string) {
  return (await personalOwner(env, orgId)) ? getSecret(env, orgId, DEVIN_CREDENTIALS) : undefined;
}

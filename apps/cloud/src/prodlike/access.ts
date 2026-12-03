import { isPaidPlan, planForOrg } from "../entitlements";
import type { RuntimeEnv } from "../runtime/env";

/**
 * Whether the org's plan includes prod-like testing: Dorks Teams. The single switch for the plan gate.
 */
export async function prodlikeAllowed(env: RuntimeEnv, orgId: string): Promise<boolean> {
  return isPaidPlan(await planForOrg(env, orgId));
}

export class GateError extends Error {
  readonly status: 400 | 404 | 409;
  /** Codes of @dorks/shared's AppError (never forbidden: that one stops the bridge). */
  readonly code: "invalid" | "not_found" | "not_configured" | "limit";
  constructor(status: GateError["status"], code: GateError["code"], message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// How the rest of the Worker reaches a pi dork's brain (brain.ts) without loading it: lifecycle.ts, jobs.ts, engine.ts and api.ts
// import this, so Pi and the agents SDK load only in the Durable Object itself (and never in the unit tests that import those modules).
import type { DorkBrain } from "./brain";
import type { RuntimeEnv } from "./env";

/** The brain of a pi session. */
export const brainOf = (env: RuntimeEnv, sessionId: string) => {
  const ns = (env as unknown as { DORK_BRAIN: DurableObjectNamespace<DorkBrain> }).DORK_BRAIN;
  return ns.get(ns.idFromName(sessionId));
};

/** Whether PI_BRAIN lets this org start pi dorks: "1" or "*" for every org, else a comma list of org ids. */
export const piBrainOn = (env: RuntimeEnv, orgId: string) => {
  const v = (env.PI_BRAIN ?? "").trim();
  return (
    v === "1" ||
    v === "*" ||
    v
      .split(",")
      .map((x) => x.trim())
      .includes(orgId)
  );
};

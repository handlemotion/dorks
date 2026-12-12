/**
 * DEV=1 only: a D1 whose every round trip (a query, or a batch) answers `ms` later, as production's does when the Worker runs far
 * from the database. Local D1 answers in about a millisecond, which hides what a route's sequential queries cost;
 * scripts/send-latency-bench.mjs sets DEV_D1_LATENCY_MS to time the send route by its round trips.
 */
const RUNS = new Set<PropertyKey>(["first", "run", "all", "raw"]);

export function slowD1(db: D1Database, ms: number): D1Database {
  const real = new WeakMap<object, D1PreparedStatement>();
  const wait = () => new Promise<void>((r) => setTimeout(r, ms));
  const statement = (s: D1PreparedStatement): D1PreparedStatement => {
    const proxy = new Proxy(s, {
      get(target, key) {
        if (key === "bind") return (...values: unknown[]) => statement(target.bind(...values));
        const value = Reflect.get(target, key, target) as unknown;
        if (typeof value !== "function") return value;
        const call = value as (...a: unknown[]) => unknown;
        return RUNS.has(key) ? async (...a: unknown[]) => (await wait(), call.apply(target, a)) : call.bind(target);
      },
    });
    real.set(proxy, s);
    return proxy;
  };
  return new Proxy(db, {
    get(target, key) {
      if (key === "prepare") return (sql: string) => statement(target.prepare(sql));
      if (key === "batch") return async (stmts: D1PreparedStatement[]) => (await wait(), target.batch(stmts.map((s) => real.get(s) ?? s)));
      const value = Reflect.get(target, key, target) as unknown;
      return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
}

const slowed = new WeakMap<object, Env>();

/** The env a request runs with: itself, or in development with DEV_D1_LATENCY_MS set, one whose D1 is {@link slowD1}. */
export function devEnv(env: Env): Env {
  const ms = env.DEV === "1" ? Number(env.DEV_D1_LATENCY_MS) : 0;
  if (!(ms > 0)) return env;
  let e = slowed.get(env);
  if (!e) slowed.set(env, (e = { ...env, DB: slowD1(env.DB, ms) }));
  return e;
}

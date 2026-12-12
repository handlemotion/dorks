/**
 * A request's laps, for its `Server-Timing` header: what each awaited step of a route cost. The browser's network panel shows them,
 * and scripts/send-latency-bench.mjs reads them per hop. The Workers clock only moves across I/O, which is what a lap measures.
 */
export type Laps = {
  /** Ends the step that began at the previous lap (or at the request's start); steps with the same name add up. */
  lap(name: string): void;
  /** The header's value: `name;dur=ms` per step, in the order they first ended. */
  header(): string;
};

export function laps(startedAt = Date.now()): Laps {
  const steps = new Map<string, number>();
  let last = startedAt;
  return {
    lap(name) {
      const now = Date.now();
      steps.set(name, (steps.get(name) ?? 0) + (now - last));
      last = now;
    },
    header: () => [...steps].map(([name, ms]) => `${name};dur=${ms}`).join(", "),
  };
}

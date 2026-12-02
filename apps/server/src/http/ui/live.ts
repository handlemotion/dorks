import { streamSSE } from "hono/streaming";
import type { Change } from "../../app";
import type { Routes } from "./shared";

// ---- live updates (Server-Sent Events): invalidations of this computer's settings, local access and account. A burst of the same
// change (a sign-in, a link coming online) goes out once, at most every 50 ms; the client reads again what changed.
export const liveRoutes: Routes = (api, app) => {
  api.get("/api/live", (c) =>
    streamSSE(c, async (stream) => {
      const send = (o: object) => stream.writeSSE({ data: JSON.stringify(o) });
      let alive = true;
      const pending = new Map<string, Change>();
      let flushTimer: ReturnType<typeof setTimeout> | undefined;
      let writing = false;
      const flush = async () => {
        flushTimer = undefined;
        if (writing) return; // the write in progress picks the new changes up
        writing = true;
        try {
          while (alive && pending.size) {
            const batch = [...pending.values()];
            pending.clear();
            for (const ch of batch) await send(ch);
          }
        } finally {
          writing = false;
        }
      };
      const off = app.hub.on((ch: Change) => {
        if (!alive) return;
        pending.set(JSON.stringify(ch), ch);
        flushTimer ??= setTimeout(() => void flush().catch(() => {}), 50);
      });
      stream.onAbort(() => {
        alive = false;
        off();
        clearTimeout(flushTimer);
      });
      await send({ t: "hello", now: app.now() });
      while (alive) {
        await stream.sleep(20_000);
        if (alive) await stream.write(": ping\n\n");
      }
    }),
  );
};

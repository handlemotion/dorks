import { Effect, Schema } from "effect";
import { stream } from "hono/streaming";
import { bootSimulator, captureSimulatorFrame, sendSimulatorAction, shutdownSimulator, simulatorStatus, type SimulatorAction } from "../../services/iosSimulator";
import { body, serviceAsync } from "../route";
import { handler, type Routes } from "./shared";

const UdidBody = Schema.Struct({
  udid: Schema.optional(Schema.String),
});

const ActionBody = Schema.Union([
  Schema.Struct({ action: Schema.Literal("tap"), udid: Schema.optional(Schema.String), x: Schema.Number, y: Schema.Number }),
  Schema.Struct({
    action: Schema.Literal("swipe"),
    udid: Schema.optional(Schema.String),
    x: Schema.Number,
    y: Schema.Number,
    toX: Schema.Number,
    toY: Schema.Number,
    durationMs: Schema.optional(Schema.Number),
  }),
  Schema.Struct({
    action: Schema.Literal("button"),
    udid: Schema.optional(Schema.String),
    button: Schema.Literals(["home", "lock", "shake", "rotateLeft", "rotateRight"]),
  }),
  Schema.Struct({
    action: Schema.Literal("appearance"),
    udid: Schema.optional(Schema.String),
    mode: Schema.Literals(["light", "dark"]),
  }),
  Schema.Struct({ action: Schema.Literal("openUrl"), udid: Schema.optional(Schema.String), url: Schema.String }),
  Schema.Struct({ action: Schema.Literal("launch"), udid: Schema.optional(Schema.String), bundleId: Schema.String }),
  Schema.Struct({ action: Schema.Literal("text"), udid: Schema.optional(Schema.String), text: Schema.String }),
]);

/** Local macOS Xcode iOS Simulator server: status, boot/shutdown, live MJPEG stream, PNG screenshot, and touch/button actions. */
export const simulatorRoutes: Routes = (api, app) => {
  const on = handler(app);

  api.get(
    "/api/simulator/status",
    on((c) => serviceAsync(() => simulatorStatus()).pipe(Effect.map((s) => c.json(s)))),
  );

  api.post(
    "/api/simulator/boot",
    on((c) =>
      body(c, UdidBody).pipe(
        Effect.flatMap((b) => serviceAsync(() => bootSimulator(b.udid))),
        Effect.map((s) => c.json(s)),
      ),
    ),
  );

  api.post(
    "/api/simulator/show",
    on((c) =>
      body(c, UdidBody).pipe(
        Effect.flatMap((b) =>
          serviceAsync(async (a) => {
            const s = await bootSimulator(b.udid);
            a.hub.emit({ t: "simulator", udid: s.activeDevice?.udid });
            return s;
          }),
        ),
        Effect.map((s) => c.json(s)),
      ),
    ),
  );

  api.post(
    "/api/simulator/shutdown",
    on((c) =>
      body(c, UdidBody).pipe(
        Effect.flatMap((b) => serviceAsync(() => shutdownSimulator(b.udid))),
        Effect.map((s) => c.json(s)),
      ),
    ),
  );

  api.get(
    "/api/simulator/screenshot",
    on((c) => {
      const udid = c.req.query("udid") || undefined;
      return serviceAsync(() => captureSimulatorFrame(udid, "png")).pipe(
        Effect.map(
          (buf) =>
            new Response(new Uint8Array(buf), {
              status: 200,
              headers: {
                "Content-Type": "image/png",
                "Cache-Control": "no-store",
              },
            }),
        ),
      );
    }),
  );

  api.get("/api/simulator/stream", (c) => {
    const udid = c.req.query("udid") || undefined;
    const rawFps = Number(c.req.query("fps") ?? "5");
    const fps = Number.isFinite(rawFps) ? Math.max(1, Math.min(15, Math.round(rawFps))) : 5;
    const intervalMs = Math.round(1000 / fps);

    c.header("Content-Type", "multipart/x-mixed-replace; boundary=frame");
    c.header("Cache-Control", "no-store, no-cache, must-revalidate");
    c.header("Connection", "keep-alive");

    return stream(c, async (s) => {
      let alive = true;
      s.onAbort(() => {
        alive = false;
      });
      while (alive) {
        const started = Date.now();
        try {
          const jpeg = await captureSimulatorFrame(udid, "jpeg");
          if (!alive) break;
          await s.write(`--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpeg.length}\r\n\r\n`);
          await s.write(new Uint8Array(jpeg));
          await s.write("\r\n");
        } catch {
          // Simulator may be booting or shut down; wait briefly before retrying or stopping.
          await s.sleep(1000);
          continue;
        }
        const elapsed = Date.now() - started;
        const wait = Math.max(20, intervalMs - elapsed);
        await s.sleep(wait);
      }
    });
  });

  api.post(
    "/api/simulator/action",
    on((c) =>
      body(c, ActionBody).pipe(
        Effect.flatMap((b) => serviceAsync(() => sendSimulatorAction(b as SimulatorAction))),
        Effect.map((r) => c.json(r)),
      ),
    ),
  );
};

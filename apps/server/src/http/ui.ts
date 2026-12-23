import { Hono } from "hono";
import { cors } from "hono/cors";
import { AppFail, type App } from "../app";
import { errBody, STATUS } from "./route";
import { safeEqual } from "./ui/shared";
import { localAccessRoutes } from "./ui/local";
import { settingsRoutes } from "./ui/settings";
import { liveRoutes } from "./ui/live";
import { linkStatusRoutes } from "./ui/phone";
import { cloudRoutes } from "./ui/cloud";
import { simulatorRoutes } from "./ui/simulator";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** The companion's loopback API the Mac app talks to (docs/architecture.md, "Companion API"). Owner-token bearer auth on everything except /api/health. */
export function uiApp(app: App): Hono {
  const api = new Hono();

  // DNS rebinding: a page on an attacker's host name that resolves to 127.0.0.1 must not reach this listener, even the routes that
  // need no token. Browsers send the name they resolved as Host; the server's own requests (the relay link) use 127.0.0.1.
  api.use("*", async (c, next) => {
    if (!LOOPBACK_HOSTS.has(new URL(c.req.url).hostname)) return c.json(errBody({ code: "forbidden", message: "forbidden" }), 403);
    return next();
  });

  api.use(
    "*",
    cors({
      origin: (origin) => (app.cfg.uiOrigins.includes(origin) ? origin : null),
      allowHeaders: ["Authorization", "Content-Type"],
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      maxAge: 600,
    }),
  );

  api.get("/api/health", (c) => c.json({ ok: true }));

  api.use("/api/*", async (c, next) => {
    if (c.req.path === "/api/health") return next();
    const header = c.req.header("authorization");
    const allowQueryToken = c.req.path === "/api/live" || c.req.path === "/api/simulator/stream" || c.req.path === "/api/simulator/screenshot";
    const presented = header?.startsWith("Bearer ") ? header.slice(7) : allowQueryToken ? c.req.query("access_token") : undefined;
    if (!presented || !safeEqual(presented, app.cfg.ownerToken)) return c.json(errBody({ code: "forbidden", message: "forbidden" }), 401);
    return next();
  });

  api.onError((e, c) => {
    if (e instanceof AppFail) return c.json(errBody(e.error), STATUS[e.error.code] as 400);
    console.error("ui request failed", c.req.method, c.req.path, e instanceof Error ? e.message.slice(0, 200) : "unknown");
    return c.json(errBody({ code: "failed", message: "Something went wrong" }), 500);
  });

  cloudRoutes(api, app);
  settingsRoutes(api, app);
  liveRoutes(api, app);
  // This computer, for Dorks Cloud sessions (docs/local-access.md): its switches, its link, the requests the relay brings, and the
  // boxes of local sessions (services/macBoxes.ts).
  localAccessRoutes(api, app);
  linkStatusRoutes(api, app);
  simulatorRoutes(api, app);
  return api;
}

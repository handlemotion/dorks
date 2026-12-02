import { Effect, Schema } from "effect";
import { callBridge } from "../../services/workspace";
import { body, serviceAsync } from "../route";
import { drive, handler, id, type Routes } from "./shared";

const Send = Schema.Struct({ requestId: Schema.String, text: Schema.String });
const path = "/api/dorks/:id/side-chats";

export const sideChatRoutes: Routes = (api, app) => {
  const on = handler(app);
  api.get(
    path,
    on((c) =>
      serviceAsync((a) => callBridge(a, id(c), "side-chat.list", {})).pipe(
        Effect.map((out) => {
          c.header("Cache-Control", "no-store");
          return c.json(out as object);
        }),
      ),
    ),
  );
  api.get(
    `${path}/:chat`,
    on((c) =>
      serviceAsync((a) => callBridge(a, id(c), "side-chat.get", { id: c.req.param("chat") })).pipe(
        Effect.map((out) => {
          c.header("Cache-Control", "no-store");
          return c.json(out as object);
        }),
      ),
    ),
  );
  api.post(
    `${path}/:chat`,
    on((c) =>
      body(c, Send).pipe(
        Effect.tap(() => drive(c)),
        Effect.flatMap((b) => serviceAsync((a) => callBridge(a, id(c), "side-chat.send", { id: c.req.param("chat"), ...b }))),
        Effect.map((out) => c.json(out as object)),
      ),
    ),
  );
  api.post(
    `${path}/:chat/stop`,
    on((c) =>
      drive(c).pipe(
        Effect.flatMap(() => serviceAsync((a) => callBridge(a, id(c), "side-chat.stop", { id: c.req.param("chat") }))),
        Effect.map(() => c.json({})),
      ),
    ),
  );
};

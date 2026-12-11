import { Effect, Schema } from "effect";
import { fail } from "../../app";
import { localAccessView, remoteLocal, setLocalAccess, waitRemoteLocal } from "../../services/local";
import { actorOf, ownsComputer } from "../../services/team";
import { connectView, startConnect } from "../../services/connect";
import { createMacBox, deleteMacBox, pauseMacBox, resumeMacBox } from "../../services/macBoxes";
import { body, intQuery, looseBody, ok, service, serviceAsync } from "../route";
import { handler, Loose, type Routes } from "./shared";

const Enabled = Schema.Struct({ enabled: Loose });

/** This computer's local access switches, a cloud session's requests to use it, and local sessions' boxes. */
export const localAccessRoutes: Routes = (api, app) => {
  const on = handler(app);
  api.get(
    "/api/local-access",
    on((c) => service((a) => c.json(localAccessView(a)))),
  );
  api.put(
    "/api/local-access",
    on((c) =>
      body(c, Enabled).pipe(
        Effect.flatMap((b) => service((a) => setLocalAccess(a, b.enabled))),
        ok(c),
      ),
    ),
  );
  // Stop allowed sessions: none are kept here (a cloud session's answer lives in its chat, on Dorks Cloud), so there is nothing to end.
  api.delete(
    "/api/local-access/sessions",
    on((c) => ok(c)(Effect.void)),
  );
  // A cloud session's request to use this computer, from dorks-cloud through the relay as the person who paired it (services/local.ts,
  // "cloud sessions"). The relay admits only them on these paths (phoneLink.ts); checked here again.
  const owner = (c: Parameters<Parameters<typeof on>[0]>[0]) =>
    service((a) => (ownsComputer(a, actorOf(c)) ? undefined : fail("forbidden", "Only this computer's owner can use it from a cloud worker")));
  api.post(
    "/api/local-access/remote",
    on((c) =>
      owner(c).pipe(
        Effect.flatMap(() => looseBody(c)),
        Effect.flatMap((b) => service((a) => c.json(remoteLocal(a, b)))),
      ),
    ),
  );
  // Local sessions (services/macBoxes.ts): dorks-cloud runs a local session's box here, through the relay, as this computer's owner.
  api.post(
    "/api/mac-boxes",
    on((c) =>
      owner(c).pipe(
        Effect.flatMap(() => looseBody(c)),
        Effect.flatMap((b) => serviceAsync(async (a) => c.json(await createMacBox(a, b)))),
      ),
    ),
  );
  api.post(
    "/api/mac-boxes/:boxId/:op{resume|pause}",
    on((c) =>
      owner(c).pipe(
        Effect.flatMap(() => serviceAsync((a) => (c.req.param("op") === "resume" ? resumeMacBox : pauseMacBox)(a, c.req.param("boxId") as string))),
        ok(c),
      ),
    ),
  );
  api.delete(
    "/api/mac-boxes/:boxId",
    on((c) =>
      owner(c).pipe(
        Effect.flatMap(() => serviceAsync((a) => deleteMacBox(a, c.req.param("boxId") as string))),
        ok(c),
      ),
    ),
  );
  // Connect flows (services/connect.ts): a provider's credential made on this computer and saved to a workspace's settings, for dorks-cloud
  // (a dork's connect tool, the Connections page) through the relay as this computer's owner, or for this app directly.
  api.post(
    "/api/connect",
    on((c) =>
      owner(c).pipe(
        Effect.flatMap(() => looseBody(c)),
        Effect.flatMap((b) => service((a) => c.json(startConnect(a, b)))),
      ),
    ),
  );
  api.get(
    "/api/connect/:id",
    on((c) =>
      owner(c).pipe(
        Effect.flatMap(() => service((a) => connectView(a, c.req.param("id") as string) ?? fail("not_found", "No such connect flow"))),
        Effect.map((v) => c.json(v)),
      ),
    ),
  );
  api.get(
    "/api/local-access/remote/:runId",
    on((c) =>
      owner(c).pipe(
        Effect.flatMap(() => intQuery(c, "waitMs")),
        Effect.flatMap((waitMs) => serviceAsync(async (a) => c.json(await waitRemoteLocal(a, c.req.param("runId") as string, waitMs)))),
      ),
    ),
  );
};

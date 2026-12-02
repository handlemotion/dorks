import { Effect, Schema } from "effect";
import { fail } from "../../app";
import { owned } from "../../services/dorks";
import { answerInput } from "../../services/inputs";
import { decideLocal, localAccessView, remoteLocal, revokeSessions, setLocalAccess, waitRemoteLocal } from "../../services/local";
import { actorOf, ownsComputer } from "../../services/team";
import { createMacBox, deleteMacBox, pauseMacBox, resumeMacBox } from "../../services/macBoxes";
import { body, intQuery, looseBody, ok, service, serviceAsync } from "../route";
import { drive, handler, id, Loose, type Routes } from "./shared";

const LocalDecision = Schema.Struct({ decision: Loose });
const Enabled = Schema.Struct({ enabled: Loose });
const InputAnswer = Schema.Struct({ values: Loose, dismiss: Loose });

// ---- local access: the agent's requests to use this computer (services/local.ts, docs/local-access.md)
export const localRoutes: Routes = (api, app) => {
  const on = handler(app);
  api.post(
    "/api/dorks/:id/local/:requestId",
    on((c) =>
      body(c, LocalDecision).pipe(
        Effect.flatMap((b) => service((a) => decideLocal(a, owned(a, id(c)).id, c.req.param("requestId") as string, b.decision))),
        ok(c),
      ),
    ),
  );
  // Secure inputs (services/inputs.ts, docs/secure-inputs.md): the owner fills in or dismisses an agent's request for values.
  api.post(
    "/api/dorks/:id/inputs/:requestId",
    on((c) =>
      body(c, InputAnswer).pipe(
        Effect.tap(() => drive(c)),
        Effect.flatMap((b) => serviceAsync((a) => answerInput(a, owned(a, id(c)).id, c.req.param("requestId") as string, b))),
        ok(c),
      ),
    ),
  );
  localAccessRoutes(api, app);
};

/**
 * This computer's local access switches and a cloud session's requests to use it. The Mac app's companion mounts only these: its
 * agents are cloud sessions, whose own chats keep each session's answer.
 */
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
  api.delete(
    "/api/local-access/sessions",
    on((c) => ok(c)(service((a) => revokeSessions(a, c.req.query("dork") || undefined)))),
  );
  // A cloud session's request to use this computer, from dorks-cloud through the relay as the person who paired it (services/local.ts,
  // "cloud sessions"). The relay admits only them on these paths (phoneLink.ts); checked here again.
  const owner = (c: Parameters<Parameters<typeof on>[0]>[0]) =>
    service((a) => (ownsComputer(a, actorOf(c)) ? undefined : fail("forbidden", "Only this computer's owner can use it from a cloud session")));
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

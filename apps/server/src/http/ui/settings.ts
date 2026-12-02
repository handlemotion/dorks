import { Effect } from "effect";
import { settingsView, updateSettings } from "../../services/settings";
import { fail } from "../../app";
import { looseBody, service } from "../route";
import { handler, type Routes } from "./shared";

// ---- settings: the Mac app's own settings are this computer's local access (Settings › This computer); everything else is the
// org's, on Dorks Cloud.
export const settingsRoutes: Routes = (api, app) => {
  const on = handler(app);
  api.get(
    "/api/settings",
    on((c) => service((a) => c.json(settingsView(a)))),
  );
  api.put(
    "/api/settings",
    on((c) =>
      Effect.gen(function* () {
        const patch = yield* looseBody(c);
        if (Object.keys(patch).some((k) => k !== "localAlwaysAllow")) yield* service(() => fail("invalid", "Only localAlwaysAllow can be set on this computer"));
        yield* service((a) => updateSettings(a, patch));
        return c.json({});
      }),
    ),
  );
};

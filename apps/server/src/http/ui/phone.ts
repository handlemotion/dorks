import { phoneLink } from "../../services/phoneLink";
import { service } from "../route";
import { handler, type Routes } from "./shared";

/** Whether this computer is linked to the relay and connected: the Mac app's Settings › This computer reads it. */
export const linkStatusRoutes: Routes = (api, app) => {
  const on = handler(app);
  api.get(
    "/api/phone",
    on((c) => service((a) => c.json(phoneLink(a).view()))),
  );
};

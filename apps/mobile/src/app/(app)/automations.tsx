import { Redirect } from "expo-router";

/** Automations lives inside the main center island; redirect deep links there. */
export default function AutomationsRedirect() {
  return <Redirect href={{ pathname: "/", params: { page: "automations" } }} />;
}

import { Redirect } from "expo-router";

/** Usage lives inside the main center island; redirect deep links (including dorks://usage from the iOS widget) there. */
export default function UsageRedirect() {
  return <Redirect href={{ pathname: "/", params: { page: "usage" } }} />;
}

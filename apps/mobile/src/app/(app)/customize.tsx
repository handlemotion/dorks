import { Redirect } from "expo-router";

/** Plugins lives inside the main center island; redirect deep links there. */
export default function CustomizeRedirect() {
  return <Redirect href={{ pathname: "/", params: { page: "plugins" } }} />;
}

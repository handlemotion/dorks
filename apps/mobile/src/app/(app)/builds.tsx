import { Redirect } from "expo-router";

/** Builds lives inside the main center island; redirect deep links there. */
export default function BuildsRedirect() {
  return <Redirect href={{ pathname: "/", params: { page: "builds" } }} />;
}

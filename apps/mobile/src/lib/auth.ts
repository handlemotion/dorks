import { expoClient } from "@better-auth/expo/client";
import { emailOTPClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";
import * as SecureStore from "expo-secure-store";
import { CLOUD_URL } from "./config";

/** Better Auth against the relay; the session (and its cookie) is kept in the keychain. */
export const authClient = createAuthClient({
  baseURL: CLOUD_URL,
  plugins: [expoClient({ scheme: "dorks", storagePrefix: "dorks", storage: SecureStore }), emailOTPClient()],
});

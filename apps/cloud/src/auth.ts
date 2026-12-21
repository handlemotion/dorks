import { expo } from "@better-auth/expo";
import { betterAuth } from "better-auth";
import { bearer, emailOTP, jwt, organization } from "better-auth/plugins";
import { billing } from "./billing";
import { sendSignInCode } from "./email";
import { adoptGithubSignIn, githubSignIn } from "./github/signIn";
import { jwtOptions, organizationOptions, teamsDatabaseHooks } from "./teams";

export const APP_BUNDLE_ID = "build.dorks.ios";

const google = (env: Env) => (env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET ? { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET } : undefined);

/**
 * Which sign-in methods the app may offer (`GET /v1/sign-in-methods`): Apple always, Google, GitHub and email codes once configured.
 * appleWeb: Apple's web redirect flow (dorks.build), which needs APPLE_CLIENT_SECRET; native sign-in does not. GitHub is the Dorks
 * Agents App's OAuth client, so signing in with it also authorizes the account sessions commit as (src/github/signIn.ts).
 */
export const signInMethods = (env: Env) => ({
  google: google(env) !== undefined,
  github: githubSignIn(env) !== undefined,
  apple: true,
  email: !!env.EMAIL_FROM,
  appleWeb: !!env.APPLE_CLIENT_SECRET,
});

/** Web pages that sign in from the browser (dorks.build), plus local dev servers under DEV=1. */
export const webOrigins = (env: Env) => [
  ...(env.DORKS_WEB_ORIGIN ? [env.DORKS_WEB_ORIGIN] : []),
  ...(env.DEV === "1" ? ["http://localhost:4321", "http://127.0.0.1:4321", "http://localhost:3000", "http://127.0.0.1:3000", "http://localhost:8788", "http://127.0.0.1:8788"] : []),
];

function createAuth(env: Env) {
  const dev = env.DEV === "1";
  const googleProvider = google(env);
  const githubProvider = githubSignIn(env);
  return betterAuth({
    database: env.DB,
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    trustedOrigins: ["dorks://", "https://appleid.apple.com", ...webOrigins(env), ...(dev ? ["exp://", "exp://**"] : [])],
    // Simulator and smoke-test sign-in only; production accounts come from Apple, Google or an email code.
    emailAndPassword: { enabled: dev && env.DEV_PASSWORD_SIGNIN === "1" },
    socialProviders: {
      apple: {
        clientId: env.APPLE_CLIENT_ID || APP_BUNDLE_ID,
        // Only the web redirect flow uses the client secret. The app signs in with the native ID token, which is
        // verified against Apple's keys with the bundle id as audience, so the secret can stay unset.
        clientSecret: env.APPLE_CLIENT_SECRET ?? "",
        appBundleIdentifier: APP_BUNDLE_ID,
      },
      // Web OAuth: the app opens it in an ASWebAuthenticationSession and the expo plugin returns to dorks://.
      ...(googleProvider ? { google: { ...googleProvider, prompt: "select_account" as const } } : {}),
      // The Dorks Agents App's OAuth client: signing in also authorizes the member's GitHub account (src/github/signIn.ts).
      ...(githubProvider ? { github: githubProvider } : {}),
    },
    // Personal org on sign-up, and it is the new session's active org (src/teams.ts). A GitHub sign-in's token becomes the
    // member's own GitHub grant and leaves the account row.
    databaseHooks: {
      ...teamsDatabaseHooks(env),
      account: {
        create: { after: (account) => adoptGithubSignIn(env, account) },
        update: { after: (account) => adoptGithubSignIn(env, account as never) },
      },
    },
    // One plugin per entry, so adding one stays a one-line change.
    plugins: [
      bearer(),
      expo(),
      emailOTP({
        otpLength: 6,
        expiresIn: 600,
        allowedAttempts: 5,
        sendVerificationOTP: async ({ email, otp, type }) => {
          if (type !== "sign-in") return;
          await sendSignInCode(env, email, otp);
        },
      }),
      organization(organizationOptions(env)),
      jwt(jwtOptions(env)),
      billing(env), // Stripe; after organization(), whose hooks it wraps to keep the seat count in sync
    ],
  });
}

let auth: ReturnType<typeof createAuth> | undefined;

/** One Better Auth instance per isolate (the env does not change within one). */
export const getAuth = (env: Env) => (auth ??= createAuth(env));

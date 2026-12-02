// Prints the SQL Better Auth still needs on top of migrations/*.sql: applies every migration to an in-memory
// SQLite, then asks Better Auth's getMigrations for the difference. Run after a Better Auth upgrade or a plugin
// change and put what it prints into a new numbered migration (never edit an applied one). Prints nothing when
// the migrations are complete.
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { betterAuth } from "better-auth";
import { bearer, emailOTP, jwt, organization } from "better-auth/plugins";
import { expo } from "@better-auth/expo";
import { stripe } from "@better-auth/stripe";
import Stripe from "stripe";
import { getMigrations } from "better-auth/db/migration";

const db = new DatabaseSync(":memory:");
const dir = new URL("../migrations/", import.meta.url);
for (const name of readdirSync(dir)
  .filter((f) => f.endsWith(".sql"))
  .sort())
  db.exec(readFileSync(new URL(name, dir), "utf8"));

// Mirror the schema-relevant options of src/auth.ts (and src/teams.ts).
const auth = betterAuth({
  database: db,
  baseURL: "http://localhost",
  secret: "schema-only-not-a-secret-0123456789abcdef",
  emailAndPassword: { enabled: true },
  socialProviders: { apple: { clientId: "x", clientSecret: "x" } },
  plugins: [
    bearer(),
    expo(),
    emailOTP({ sendVerificationOTP: async () => {} }),
    organization({ schema: { organization: { additionalFields: { personalUserId: { type: "string", required: false, input: false } } } } }),
    jwt(),
    stripe({
      stripeClient: new Stripe("sk_test_schema_only"),
      stripeWebhookSecret: "schema-only",
      organization: { enabled: true },
      subscription: { enabled: true, plans: [] },
    }),
  ],
});
const { compileMigrations } = await getMigrations(auth.options);
const sql = (await compileMigrations()).trim().replace(/^;$/, "");
console.log(sql || "-- Up to date: migrations/ already hold every table and column Better Auth needs.");

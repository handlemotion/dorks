import { describe, expect, it } from "vite-plus/test";
import type { InputField } from "./inputs.ts";
import { freeVaultName, VAULT_NAME, vaultFromInput, vaultNameFrom, vaultRef, vaultRefs } from "./vault.ts";

const field = (name: string, kind: InputField["kind"], label = name): InputField => ({ name, label, kind });
const all = (fields: InputField[]) => new Set(fields.map((f) => f.name));

describe("the vault's names and references", () => {
  it("names an item from its title, always a valid name", () => {
    expect(vaultNameFrom("Stripe (live) login")).toBe("stripe_live_login");
    expect(vaultNameFrom("1Password export")).toBe("item_1password_export");
    expect(vaultNameFrom("🔑")).toBe("item");
    expect(VAULT_NAME.test(vaultNameFrom("x".repeat(90)))).toBe(true);
  });

  it("picks the first free name in a scope", () => {
    expect(freeVaultName("stripe", new Set())).toBe("stripe");
    expect(freeVaultName("stripe", new Set(["stripe", "stripe_2"]))).toBe("stripe_3");
    expect(VAULT_NAME.test(freeVaultName("a".repeat(32), new Set(["a".repeat(32)])))).toBe(true);
  });

  it("gives a one-value secret its own name as reference, and other fields item_field", () => {
    expect(vaultRef("openai", "value", "secret")).toBe("openai");
    expect(vaultRefs({ name: "stripe", kind: "login", fields: [{ key: "username" }, { key: "password" }] })).toEqual(["stripe_username", "stripe_password"]);
  });
});

describe("what a secure input becomes in the vault", () => {
  it("never keeps a one-time code", () => {
    const fields = [field("code", "otp")];
    expect(vaultFromInput(fields, all(fields))).toBeNull();
  });

  it("keeps a lone key as a secret", () => {
    const fields = [field("cf_token", "secret")];
    expect(vaultFromInput(fields, all(fields))).toEqual({ kind: "secret", fields: [{ key: "value", label: "Value", kind: "secret", from: "cf_token" }] });
  });

  it("keeps an email and a password as a login, and drops the code asked with them", () => {
    const fields = [field("stripe_email", "email"), field("stripe_password", "secret"), field("stripe_otp", "otp")];
    const v = vaultFromInput(fields, all(fields));
    expect(v?.kind).toBe("login");
    expect(v?.fields.map((f) => [f.key, f.kind, f.from])).toEqual([
      ["username", "email", "stripe_email"],
      ["password", "secret", "stripe_password"],
    ]);
  });

  it("recognizes a card by its number and security code", () => {
    const fields = [field("card_number", "secret", "Card number"), field("card_exp", "text", "Expiry"), field("card_cvc", "secret", "CVC"), field("card_name", "text", "Name on card")];
    const v = vaultFromInput(fields, all(fields));
    expect(v?.kind).toBe("card");
    expect(v?.fields.map((f) => [f.key, f.from])).toEqual([
      ["holder", "card_name"],
      ["number", "card_number"],
      ["expiry", "card_exp"],
      ["cvc", "card_cvc"],
    ]);
  });

  it("keeps anything else with the request's own fields, and only what was filled in", () => {
    const fields = [field("client_id", "text"), field("client_secret", "secret"), field("tenant", "text", "Tenant"), field("region", "text")];
    const v = vaultFromInput(fields, new Set(["client_id", "client_secret", "tenant"]));
    expect(v?.kind).toBe("secret");
    expect(v?.fields.map((f) => f.key)).toEqual(["client_id", "client_secret", "tenant"]);
  });

  it("keeps every field when long input names share their first 31 characters", () => {
    const fields = [field("provider_credentials_production_client_id", "secret"), field("provider_credentials_production_client_secret", "secret")];
    const out = vaultFromInput(fields, all(fields))!;
    const keys = out.fields.map((f) => f.key);
    expect(new Set(keys).size).toBe(2);
    expect(out.fields.map((f) => f.from)).toEqual(fields.map((f) => f.name));
    for (const k of keys) expect(k.length).toBeLessThanOrEqual(31);
  });
});

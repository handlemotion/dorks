/** Mail through Cloudflare Email Service (the `EMAIL` send_email binding), from EMAIL_FROM. */
async function send(env: Env, to: string, subject: string, text: string, what: string) {
  try {
    await env.EMAIL.send({ from: { email: env.EMAIL_FROM, name: "Dorks" }, to, subject, text });
  } catch (e) {
    // Codes such as E_SENDER_DOMAIN_NOT_CONFIGURED, E_RECIPIENT_SUPPRESSED, E_RATE_LIMIT_EXCEEDED.
    console.error("email send failed", (e as { code?: string }).code ?? "", (e as Error).message);
    if (env.DEV !== "1") throw new Error(`Could not send ${what}`);
  }
}

/** The sign-in code email. A dev relay also prints the code to its log. */
export async function sendSignInCode(env: Env, email: string, otp: string) {
  if (env.DEV === "1") console.log(`[dev] sign-in code for ${email}: ${otp}`);
  await send(env, email, `${otp} is your Dorks code`, `Your Dorks sign-in code is ${otp}. It expires in 10 minutes.\n\nIf you didn't ask for it, ignore this email.`, "code");
}

/**
 * A team invitation. The link opens the app (dorks://invite/<id>), which accepts it with
 * POST /api/auth/organization/accept-invitation once signed in with this address. The code is the same id, for typing.
 */
export async function sendInvitation(env: Env, { id, email, role, orgName, inviterName }: { id: string; email: string; role: string; orgName: string; inviterName: string }) {
  if (env.DEV === "1") console.log(`[dev] invitation for ${email} to ${orgName}: ${id}`);
  await send(
    env,
    email,
    `${inviterName} invited you to ${orgName} on Dorks`,
    `${inviterName} invited you to join ${orgName} on Dorks as ${role === "admin" ? "an admin" : `a ${role}`}.\n\n` +
      `Open it in the Dorks app: dorks://invite/${id}\n` +
      `Or, in the app, enter this invitation code: ${id}\n\n` +
      `Sign in with ${email} to accept. The invitation expires in 7 days. If you don't know ${inviterName}, ignore this email.`,
    "invitation",
  );
}

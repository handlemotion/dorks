// What a refused worker start waits on (docs/onboarding.md): Boat or GitHub, asked of the owner by card when a worker first needs it
// instead of up front. The Worker tags the refusal it hands the dork (`dork_create`'s error) with a marker; the dork's thread draws a
// failed `dork_create` that carries one as a Connect card.

export type SetupNeed = "boat" | "github";

/** A refusal's text with its marker first, e.g. "[setup:github] Authorize your GitHub account…". */
export const setupNeededText = (need: SetupNeed, why: string) => `[setup:${need}] ${why}`;

/** The setup a refusal's text waits on, or undefined when it carries no marker. */
export function setupNeedOf(text: string | undefined): SetupNeed | undefined {
  const m = /\[setup:(boat|github)\]/.exec(text ?? "");
  return m ? (m[1] as SetupNeed) : undefined;
}

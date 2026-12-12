import { z } from "zod";

/**
 * A dork card (`card_show`): a fixed card in a dork's thread with the dork's words and one to three actions. The card is drawn from
 * the tool call itself, so nothing is stored for it: tapping an action sends its `reply` as the owner's next message, and the card
 * reads which action was taken back from that message (`cardChoice`). A link action opens its URL instead and leaves the card open.
 */
export const CARD_TOOL = "mcp__dorks__card_show";

const label = z.string().trim().min(1).max(40).describe('The button\'s words, short: "Do it", "Not now", "Pause it".');
const replyAction = z.strictObject({
  label,
  reply: z.string().trim().min(1).max(500).describe('Sent to you as the user\'s message when they tap it: say what they chose in their words, e.g. "Yes, open the PR".'),
});
const linkAction = z.strictObject({
  label,
  url: z
    .url({ protocol: /^https?$/ })
    .max(2000)
    .describe("Opens this http(s) URL instead of sending a reply."),
});

export const cardRequest = z.strictObject({
  title: z.string().trim().min(1).max(80).describe("A few words: what this is about."),
  text: z.string().trim().min(1).max(300).describe("One or two sentences: the offer or the choice."),
  actions: z
    .array(z.union([replyAction, linkAction]))
    .min(1)
    .max(3)
    .describe("One to three buttons, the main one first.")
    .refine((actions) => new Set(actions.map((a) => a.label)).size === actions.length, "Action labels must be unique.")
    .refine((actions) => {
      const replies = actions.flatMap((a) => ("reply" in a ? [a.reply] : []));
      return new Set(replies).size === replies.length;
    }, "Action replies must be unique."),
});
export type Card = z.infer<typeof cardRequest>;
export type CardAction = Card["actions"][number];

/** The card a `card_show` call showed, or undefined when its input is not one (an older or malformed call). */
export function parseCard(input: unknown): Card | undefined {
  const card = cardRequest.safeParse(input);
  return card.success ? card.data : undefined;
}

/** Which of the card's reply actions the owner's next message is (the index into `actions`), or undefined when it is none of them. */
export function cardChoice(card: Card, next: string | undefined): number | undefined {
  const said = next?.trim();
  if (!said) return undefined;
  const i = card.actions.findIndex((a) => "reply" in a && a.reply === said);
  return i < 0 ? undefined : i;
}

/**
 * A brain artifact (a document or a table the dork wrote, saved with `artifact_save` in apps/cloud/src/runtime/brainTools.ts), shown in the
 * dork's thread as a card and listed in Details › Artifacts. The card is drawn from a tool_use event of this name that the brain writes;
 * tapping it opens the artifact.
 */
export const ARTIFACT_TOOL = "dorks_artifact";

export const artifactKind = z.enum(["doc", "table"]);
export type ArtifactKind = z.infer<typeof artifactKind>;

/** What the card's event carries: enough to draw it without reading the artifact. */
export const artifactCard = z.object({
  id: z.string().min(1).max(64),
  title: z.string().min(1).max(120),
  kind: artifactKind,
  /** The first words of it, for the card. */
  summary: z.string().max(300).optional(),
});
export type ArtifactCard = z.infer<typeof artifactCard>;

export const parseArtifactCard = (input: unknown): ArtifactCard | undefined => {
  const card = artifactCard.safeParse(input);
  return card.success ? card.data : undefined;
};

/** A saved artifact as GET /api/dorks/:id/artifacts/:artifactId returns it; `content` is Markdown (a table is a Markdown table). */
export type BrainArtifact = ArtifactCard & { content: string; createdAt: number };

/**
 * A link card: a link a dork shared with `link_share` (a PR, a deploy, a doc), drawn in its message as a card with the page's title,
 * description, image and domain. In the message it is a markdown link whose title is `LINK_CARD`, e.g.
 * `[Fix login](https://github.com/o/r/pull/12 "dorks-link")`, so anything that does not know cards (a notification, GitHub) shows a
 * plain link. The app reads the card from the server (GET /api/links?url=, apps/cloud/src/runtime/linkCards.ts); a page that could
 * not be read is `unfurled: false` and the card shows the link's text and domain only.
 */
export const LINK_CARD = "dorks-link";

export const linkCard = z.object({
  url: z.string().min(1).max(2000),
  /** The host, without `www.`: "github.com". */
  domain: z.string().min(1).max(253),
  title: z.string().max(300).optional(),
  description: z.string().max(500).optional(),
  /** The page's picture (og:image or twitter:image), fetched by the server and kept as a chat image: `dorks-image:<imageId>`. */
  imageId: z
    .string()
    .regex(/^[0-9a-f]{32}$/)
    .optional(),
  siteName: z.string().max(100).optional(),
  /** The site's icon (its favicon), fetched by the server and kept like the picture: an inline reference to the site shows it. */
  iconId: z
    .string()
    .regex(/^[0-9a-f]{32}$/)
    .optional(),
  /** False when the page could not be read (private, offline, not HTML, blocked): the card falls back to the link's text and domain. */
  unfurled: z.boolean(),
});
export type LinkCard = z.infer<typeof linkCard>;

export const parseLinkCard = (input: unknown): LinkCard | undefined => {
  const card = linkCard.safeParse(input);
  return card.success ? card.data : undefined;
};

/** The markdown line that shows `url` as a link card, with `text` as the link's words (what a plain renderer shows). */
export function linkCardMarkdown(url: string, text: string): string {
  const words =
    text
      .replace(/[[\]\n\r]/g, " ")
      .replace(/\s+/g, " ")
      .trim() || url;
  // Characters that would end or split the link's target are written percent-encoded, so the URL stays one token.
  const target = url.replace(/[\s()<>"]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0"));
  return `[${words}](${target} "${LINK_CARD}")`;
}

/**
 * A worker reference: one of a dork's workers named in its message (`worker_share`), drawn inline in the sentence as the worker's
 * face (its live status) and title, opening the worker (references.ts). In the message it is a markdown link to `dorks-worker:<id>`,
 * e.g. `[Fix login](dorks-worker:a1b2c3)`; anything that does not know the scheme shows the link's words.
 */
export const WORKER_ATTACHMENT = "dorks-worker:";

/** The markdown link that names worker `id`, with `title` as its words (what shows until the worker's data arrives). */
export function workerAttachmentMarkdown(id: string, title: string): string {
  const words =
    title
      .replace(/[[\]\n\r]/g, " ")
      .replace(/\s+/g, " ")
      .trim() || "Worker";
  return `[${words}](${WORKER_ATTACHMENT}${id})`;
}

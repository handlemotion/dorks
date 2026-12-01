import { z } from "zod";

/** A question card rides the tool transcript on both the socket and cloud transports. */
export const QUESTION_TOOL = "DorksQuestion";
const options = z
  .array(
    z.strictObject({
      label: z.string().trim().min(1).max(100),
      description: z.string().trim().min(1).max(240).optional(),
    }),
  )
  .min(2)
  .max(5)
  .refine((choices) => new Set(choices.map((choice) => choice.label)).size === choices.length, "Option labels must be unique.");
const question = z.strictObject({ question: z.string().trim().min(1).max(400), options });
export const questionRequest = z.strictObject({ questions: question.array().min(1).max(4) });
/** Older transcripts can still contain open-ended questions. */
export const questionTranscript = questionRequest.extend({ questions: question.extend({ options: options.optional() }).array().min(1).max(4) });
export type Question = z.infer<typeof questionTranscript>["questions"][number];

const replyHeader = /^> (Answered|Skipped) your questions \(([0-9a-f-]{36})\)\n\n/;

/** A regular user message carries its question context and the card ID, like a quoted chat reply. */
export function questionReply(id: string, questions: Question[], answers: (string | undefined)[]): string {
  const skipped = !answers.some(Boolean);
  return [`> ${skipped ? "Skipped" : "Answered"} your questions (${id})`, ...questions.map(({ question }, i) => `${question}\n${answers[i] ? `Answer: ${answers[i]}` : "Skipped"}`)].join("\n\n");
}

export function parseQuestionReply(text: string): { id: string; status: "answered" | "skipped"; body: string } | undefined {
  const match = replyHeader.exec(text);
  if (match) return { id: match[2], status: match[1] === "Skipped" ? "skipped" : "answered", body: text.slice(match[0].length) };
}

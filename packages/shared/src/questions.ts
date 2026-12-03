import { NOTIFY_TAG } from "./autonomy.ts";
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
const question = z.strictObject({
  question: z.string().trim().min(1).max(400),
  options,
  multiSelect: z.boolean().optional().describe("Allow selecting more than one option. Use for independent choices."),
});
export const questionRequest = z.strictObject({ questions: question.array().min(1).max(4) });
/** Older transcripts can still contain open-ended questions. */
export const questionTranscript = questionRequest.extend({ questions: question.extend({ options: options.optional() }).array().min(1).max(4) });
export type Question = z.infer<typeof questionTranscript>["questions"][number];

export const questionSubmission = questionTranscript
  .extend({
    id: z.uuid(),
    answers: z.array(z.array(z.string().max(100)).max(5)).max(4),
  })
  .refine(
    ({ questions, answers }) =>
      questions.length === answers.length &&
      questions.every((question, i) => {
        const selected = answers[i];
        return (question.multiSelect || selected.length <= 1) && new Set(selected).size === selected.length && selected.every((label) => question.options?.some((option) => option.label === label));
      }),
    "Select valid options for each question.",
  );
export type QuestionSubmission = z.infer<typeof questionSubmission>;

const questionStatus = z.enum(["answered", "skipped"]);
export const questionResponse = z.object({ id: z.uuid(), status: questionStatus, body: z.string() });
export type QuestionResponse = z.infer<typeof questionResponse>;

export function questionNotification({ id, questions, answers }: QuestionSubmission) {
  const status = answers.some((selected) => selected.length > 0) ? ("answered" as const) : ("skipped" as const);
  const responses = questions.map(({ question }, i) => ({ question, selected: answers[i] }));
  const body = responses.map(({ question, selected }) => `${question}\n${selected.length ? selected.join(", ") : "Skipped"}`).join("\n\n");
  // Escape markup in question and option text before placing it in the event envelope.
  const data = JSON.stringify(responses, null, 2).replaceAll("<", "\\u003c");
  const text = `<${NOTIFY_TAG} source="question" kinds="question_responded">\nQuestion card ${id} was ${status}. An empty selection means skipped and gives no direction.\n${data}\n</${NOTIFY_TAG}>`;
  return { text, response: { id, status, body } satisfies QuestionResponse };
}

const replyHeader = /^> (Answered|Skipped) your questions \(([0-9a-f-]{36})\)\n\n/;

/** Reads question responses stored by older clients as user messages. */
export function parseQuestionReply(text: string): QuestionResponse | undefined {
  const match = replyHeader.exec(text);
  if (match) return { id: match[2], status: match[1] === "Skipped" ? "skipped" : "answered", body: text.slice(match[0].length) };
}

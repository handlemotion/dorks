import { z } from "zod";
import type { CrewToolDef } from "./crew";

// Feedback (docs/feedback.md): any agent with the dorks MCP server (a dork inside its sandbox, or the owner's other agents on `POST /mcp`)
// can report a problem with Dorks itself, or something the user wants Dorks to know, with `feedback_send`. The server files it as an
// issue in the Dorks repository. One table for the tool, the shape and the skill, so both MCP servers say exactly the same thing.

/** Where reports go, unless the server's `DORKS_FEEDBACK_REPO` names another repository (development). */
export const FEEDBACK_REPO = "handlemotion/dorks";
/** Reports one caller (a dork, or the owner's external agents together) may file per hour. */
export const MAX_FEEDBACK_PER_HOUR = 5;

export const FEEDBACK_KINDS = ["setup", "hook", "tool", "bug", "mismatch", "suggestion", "user"] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];

const KIND_TEXT: Record<FeedbackKind, string> = {
  setup: "Setup problem",
  hook: "Hook problem",
  tool: "Dorks tool problem",
  bug: "Bug",
  mismatch: "Unexpected behaviour",
  suggestion: "Suggestion",
  user: "From the user",
};

const text = (max: number) => z.string().trim().min(1).max(max);

export const feedbackInput = z.strictObject({
  kind: z.enum(FEEDBACK_KINDS),
  title: text(120),
  summary: text(4000),
  expected: text(2000).optional(),
  actual: text(2000).optional(),
  steps: z.array(text(500)).max(20).optional(),
  userWords: text(2000).optional(),
  suggestion: text(2000).optional(),
  impact: z.enum(["blocking", "workaround", "minor"]).optional(),
  context: text(2000).optional(),
});
export type FeedbackInput = z.infer<typeof feedbackInput>;

/** Well-known token shapes, for secrets the server never saw (one the agent was handed, or printed). `$1` keeps a prefix. */
const TOKEN_SHAPES: [RegExp, string][] = [
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, "[redacted]"],
  [/\bsk-(?:ant-)?[A-Za-z0-9_-]{20,}/g, "[redacted]"],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, "[redacted]"],
  [/\bAKIA[0-9A-Z]{16}\b/g, "[redacted]"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, "[redacted]"],
  [/(\b[Bb]earer\s+)[A-Za-z0-9._~+/=-]{16,}/g, "$1[redacted]"],
  [/([?&](?:_token|token|access_token|key|sig|signature)=)[^&\s"']+/g, "$1[redacted]"],
];

/** Replaces well-known token shapes (GitHub, Anthropic, OpenAI, Slack, AWS, JWTs, bearer headers, token query parameters). */
export const scrubTokenShapes = (text: string) => TOKEN_SHAPES.reduce((out, [re, to]) => out.replace(re, to), text);

/** Every free-text field of a report through `scrub` (the caller's known secret values), then the token shapes. */
export function scrubFeedback(f: FeedbackInput, scrub: (s: string) => string = (s) => s): FeedbackInput {
  const clean = (s: string) => scrubTokenShapes(scrub(s));
  const opt = (s: string | undefined) => (s === undefined ? undefined : clean(s));
  return {
    ...f,
    title: clean(f.title),
    summary: clean(f.summary),
    expected: opt(f.expected),
    actual: opt(f.actual),
    steps: f.steps?.map(clean),
    userWords: opt(f.userWords),
    suggestion: opt(f.suggestion),
    context: opt(f.context),
  };
}

/** What `feedback_send` answers. */
export interface FeedbackResult {
  url: string;
  number: number;
}

export const FEEDBACK_TOOL: Omit<CrewToolDef, "audience"> = {
  name: "feedback_send",
  title: "Send feedback to the Dorks team",
  description:
    "Report a problem with Dorks itself, or pass on what the user wants the Dorks team to know. It becomes a public issue in the Dorks repository on GitHub. " +
    "Use it when the sandbox setup is broken (a missing tool or variable, a failing setup step), a Dorks hook or tool misbehaves, Dorks did not do what its docs or " +
    "your instructions said, or the user asks you to report a bug or an idea. Not for bugs in the user's own project. Read the send-feedback skill " +
    "(skill://send-feedback/SKILL.md) for the shape. Never include secrets, private code, private repository names or personal data. At most 5 an hour.",
  inputSchema: {
    type: "object",
    properties: {
      kind: {
        type: "string",
        enum: [...FEEDBACK_KINDS],
        description:
          "setup: the box or its build (tools, variables, services). hook: a Dorks hook blocked or rewrote something wrongly. tool: a dorks MCP tool failed or misled. " +
          "bug: something else in Dorks broke. mismatch: Dorks worked, but not the way its docs or instructions said. suggestion: an improvement. user: the user asked you to pass this on.",
      },
      title: { type: "string", description: "One line, at most 120 characters, that names the problem: `preview_show fails for a server on 127.0.0.1`." },
      summary: { type: "string", description: "What happened and why it matters, in a few sentences." },
      expected: { type: "string", description: "What you expected Dorks to do." },
      actual: { type: "string", description: "What it did instead: the error message or the output, trimmed to the relevant lines." },
      steps: { type: "array", items: { type: "string" }, description: "How to reproduce it, one step per item." },
      userWords: { type: "string", description: "For kind user: what the user said, in their words." },
      suggestion: { type: "string", description: "A fix or improvement you would propose." },
      impact: { type: "string", enum: ["blocking", "workaround", "minor"], description: "blocking: you could not continue. workaround: you got around it. minor: cosmetic or rare." },
      context: { type: "string", description: "Anything else that helps: the tool or hook involved, the command, versions. No secrets or private names." },
    },
    required: ["kind", "title", "summary"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, idempotentHint: false, destructiveHint: false, openWorldHint: true },
};

/** Who sent it, as the issue's footer says it. Never the repository the dork works in: it may be private. */
export interface FeedbackOrigin {
  via: "dork" | "external";
  provider?: string;
  model?: string;
  mode?: string;
}

const section = (title: string, body: string | undefined) => (body ? `### ${title}\n\n${body}\n` : "");
const quote = (s: string) =>
  s
    .split("\n")
    .map((l) => `> ${l}`)
    .join("\n");

/** The GitHub issue for a report: its title, body and labels. */
export function feedbackIssue(f: FeedbackInput, origin: FeedbackOrigin): { title: string; body: string; labels: string[] } {
  const who =
    origin.via === "dork"
      ? `a dork's agent${origin.provider ? ` (${[origin.provider, origin.model, origin.mode && origin.mode !== "code" ? `${origin.mode} mode` : undefined].filter(Boolean).join(", ")})` : ""}`
      : "an external agent on the owner's Dorks MCP server";
  const body = [
    `**${KIND_TEXT[f.kind]}**${f.impact ? ` · impact: ${f.impact}` : ""}\n`,
    `${f.summary}\n`,
    section("What the user said", f.userWords && quote(f.userWords)),
    section("Expected", f.expected),
    section("Actual", f.actual),
    section("Steps to reproduce", f.steps?.map((s, i) => `${i + 1}. ${s}`).join("\n")),
    section("Suggestion", f.suggestion),
    section("Context", f.context),
    `---\n<sub>Sent with \`feedback_send\` by ${who}.</sub>`,
  ]
    .filter(Boolean)
    .join("\n");
  return { title: f.title, body, labels: ["feedback", `feedback:${f.kind}`] };
}

// ---------------------------------------------------------------- the skill both MCP servers serve (skill://send-feedback/SKILL.md)

export const FEEDBACK_SKILL_NAME = "send-feedback";

export const FEEDBACK_SKILL_DESCRIPTION =
  "Report a problem with Dorks itself to the Dorks team as a GitHub issue, with feedback_send. Use when the sandbox setup, a Dorks hook or a " +
  "dorks MCP tool is broken or misleading, when Dorks behaves differently from its docs or your instructions, when you have a concrete " +
  "improvement, or when the user asks you to report something to the Dorks team.";

export const FEEDBACK_SKILL = `# Send feedback

\`feedback_send\` files a report about Dorks (the app, its sandboxes, its hooks and the \`dorks\` MCP tools) as a public issue in the
Dorks repository on GitHub, where the Dorks team triages it. One good report is worth more than five vague ones.

## When to send one

- **setup**: the box or its build is broken: a tool or runtime is missing or outdated, a setup step fails, a variable or service the
  build should have is absent. (To fix the build for this owner's future workers, also propose a change with the machine-setup skill;
  feedback is for what Dorks itself should fix.)
- **hook**: a Dorks hook blocked, rewrote or injected something it should not have, or failed to (the push guard, the gh shim, a turn
  gate that sent a finished turn back).
- **tool**: a \`dorks\` MCP tool errored, timed out, returned something wrong or described itself misleadingly.
- **bug**: anything else in Dorks that broke.
- **mismatch**: Dorks worked, but not the way its docs, a tool description or your instructions said it would.
- **suggestion**: a concrete improvement you would have needed (a missing tool, a clearer message).
- **user**: the user asked you to report something to the Dorks team. Put their words in \`userWords\`, as they said them.

Not for bugs in the project you are working on, for your own mistakes, or for a failure you have not checked twice. Do not send a report
for something the user is still deciding about.

## The shape

| Field | Required | What goes in it |
|---|---|---|
| \`kind\` | yes | One of the kinds above. |
| \`title\` | yes | One line naming the problem, not the symptom's mood: \`preview_show fails for a server on 127.0.0.1\`. |
| \`summary\` | yes | What happened and why it matters, in a few sentences. |
| \`expected\` | | What you expected Dorks to do. |
| \`actual\` | | What it did: the error or output, trimmed to the lines that matter. |
| \`steps\` | | How to reproduce it, one step per item. |
| \`userWords\` | for \`user\` | What the user said, verbatim. |
| \`suggestion\` | | The fix or improvement you would propose. |
| \`impact\` | | \`blocking\`, \`workaround\` or \`minor\`. |
| \`context\` | | The tool or hook involved, the command, versions. |

Example:

\`\`\`json
{
  "kind": "tool",
  "title": "service_start times out for a server that binds after 60 s",
  "summary": "service_start gave up while the web app was still compiling, so the preview never opened.",
  "expected": "service_start waits for the port, or lets me pass a longer timeout.",
  "actual": "Error: web did not listen on port 3000 within 60 s (it did at 75 s).",
  "steps": ["service_start {\\"name\\": \\"web\\"} on a cold cache", "Watch the log: Vite is ready after about 75 s"],
  "suggestion": "Accept a timeoutSeconds argument.",
  "impact": "workaround"
}
\`\`\`

## Rules

- **It is public.** Never include a secret, token, password, private code, a private repository's or company's name, a customer's data
  or the user's personal details. Describe the problem in Dorks' own terms instead. The server also strips known token shapes, but do
  not rely on it.
- One report per problem. If you already sent it in this worker, point to that issue's URL instead of sending it again.
- Keep working on the user's task: sending feedback is a side note, not a reason to stop.
- Tell the user, in one line of your final answer, that you sent feedback and give the issue URL the tool returned.
`;

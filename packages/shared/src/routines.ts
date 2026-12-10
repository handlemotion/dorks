import { MAX_JOB_WAKES_PER_DAY, MAX_JOBS_PER_DORK, MAX_UNPROMPTED_PER_DAY, ROUTINE_SILENCE_DAYS } from "./automations.ts";

// What a dork is told about its routines (docs/automations.md), kept beside the job_* tools' descriptions so the two never drift. The
// bridge's MCP server (infra/bridge/src/mcp.ts) lists the tools with these words and adds ROUTINE_GUIDANCE to its instructions; the
// cloud's wake message (apps/cloud/src/automations/standing.ts) ends with ROUTINE_TURN_GUIDANCE. The rules follow
// docs/research/dork-architecture-2026.md, §2 Proactivity: suggest a routine, never set one up silently; routines pause after the owner's
// silence; few unprompted messages.

/** For the dork's instructions: what a routine is, and how it suggests and keeps one. */
export const ROUTINE_GUIDANCE =
  "Routines are yours: when the user wants a reminder, something checked regularly, or an eye kept on an event, suggest a routine with " +
  "job_create. It shows the user a card with Add and Dismiss and runs only once they add it, so never treat it as set up before then, and " +
  'don\'t suggest the same routine twice. When it wakes you (a <dorks-event source="job"> turn), do the work yourself and tell the user ' +
  "only what is worth their attention. Hand a repository change that ends in a PR to a worker. Change, pause, resume or delete a routine " +
  "with job_update and job_delete when the user asks, including ones they set up before; the user sees every change in the chat.";

/** The end of every routine's wake message. */
export const ROUTINE_TURN_GUIDANCE =
  "This turn comes from one of your routines, not from the user, and nobody is waiting on it. Do what the instructions ask, yourself: " +
  "look things up, check, write. If it needs a change to a repository that ends in a PR, start a worker for that part. Write to the user " +
  "only what is worth their attention (a reminder they asked for, a finding, something that broke, a decision they need to make); when " +
  `there is nothing, end your turn with (pass) alone. A reply here is an unprompted message: you get at most ${MAX_UNPROMPTED_PER_DAY} a day ` +
  `until the user writes back, and routines pause after ${ROUTINE_SILENCE_DAYS} days without a word from them. job_list, job_update ` +
  "and job_delete manage your routines.";

/** The job_* tools' descriptions. */
export const JOB_TOOL_TEXT = {
  list:
    "List your routines: the schedules and events that wake you with a message, each with its id, name, triggers, whether it is on, " +
    "suggested (waiting for the user's Add) or paused, its next time and its instructions. Also shows how often routines woke you and how " +
    "many unprompted messages you sent in the last 24 hours.",
  create:
    "Suggest a routine: something that wakes you later, on a schedule or when something happens, with your instructions. Use it when " +
    "the user asks for a reminder, a regular check, or to keep an eye on something. The user gets a card with Add and Dismiss; it runs " +
    "only once they add it, so say you suggested it, not that it is set. Ask for their time zone if you don't know it. " +
    `At most ${MAX_JOBS_PER_DORK} routines, ${MAX_JOB_WAKES_PER_DAY} wakes and ${MAX_UNPROMPTED_PER_DAY} unprompted messages a day: prefer few, sparse schedules.`,
  update:
    "Change one of your routines (job_list gives ids): its name, instructions, triggers (replaced as a whole), or enabled to pause or " +
    "resume it. Its schedules count again from now. A suggested routine stays suggested until the user adds it on its card. The user " +
    "sees the change in the chat.",
  delete: "Delete one of your routines (job_list gives ids), with its run history. To stop it for a while instead, job_update it with enabled false.",
} as const;

import { z } from "zod";

// Post-merge shipping (docs/shipping.md): after a session's pull request merges, the server keeps following the merge commit (the
// workflows it starts, other apps' checks, commit statuses, deployments) and shows it as one Ship card in the transcript. Each change
// appends a `ship` event carrying the whole snapshot; clients keep the latest per ship.

/** One thing that ran because of the merge. `skipped`: cancelled or skipped, which says nothing about the code. */
export const shipStageState = z.enum(["pending", "running", "passed", "failed", "skipped"]);
export type ShipStageState = z.infer<typeof shipStageState>;

/**
 * `workflow`: a GitHub Actions run; `migration`: a job or step in one whose name says it migrates; `check`: another app's check run;
 * `status`: a commit status; `deployment`: a GitHub deployment (one per environment); `verify`: the agent checking the change on the live
 * deployment (docs/shipping.md, "The agent").
 */
export const shipStageKind = z.enum(["workflow", "migration", "check", "status", "deployment", "verify"]);
export type ShipStageKind = z.infer<typeof shipStageKind>;

export const shipStage = z.object({
  id: z.string(),
  kind: shipStageKind,
  name: z.string(),
  state: shipStageState,
  /** Where to look: the run, the check, the deployment's log. */
  url: z.string().optional(),
  /** A deployment's live URL. */
  environmentUrl: z.string().optional(),
  /** A few words: `Cancelled`, `with 1a2b3c4` (a later commit's deploy that includes this one). */
  detail: z.string().optional(),
  /**
   * `verify`: the agent's screenshot of the live page (`ship_verify`), a `dorks-image` id of the session's org. The card shows it under
   * the agent's note; the web resolves the id to its server's image URL.
   */
  image: z.string().optional(),
  startedAt: z.number().optional(),
  endedAt: z.number().optional(),
});
export type ShipStage = z.infer<typeof shipStage>;

/**
 * `watching`: still running or waiting for things to start; `shipped`: everything that ran passed; `failed`: something failed (the
 * server keeps watching for re-runs until the watch ends); `stalled`: still not done when the watch ended; `quiet`: nothing ran on the
 * merge commit.
 */
export const shipStatus = z.enum(["watching", "shipped", "failed", "stalled", "quiet"]);
export type ShipStatus = z.infer<typeof shipStatus>;

export const shipView = z.object({
  id: z.number().int(),
  repo: z.string(),
  number: z.number().int(),
  url: z.string(),
  title: z.string().optional(),
  baseRef: z.string(),
  /** The merge commit. */
  sha: z.string(),
  status: shipStatus,
  stages: z.array(shipStage),
  /** When the PR merged. */
  startedAt: z.number(),
  /** When the server stopped watching; absent while it watches. */
  endedAt: z.number().optional(),
});
export type ShipView = z.infer<typeof shipView>;

/**
 * One of a session's pull requests as the sidebar shows it (`prs` on a dork, oldest first): its state, and while the server still
 * follows what its merge set off, that ship's status and stages.
 */
export type SessionPr = {
  repo: string;
  number: number;
  url: string;
  title?: string;
  state: "open" | "merged" | "closed";
  /** Open and GitHub says it no longer merges cleanly into its base (merge conflicts). */
  conflict?: true;
  ship?: { status: ShipStatus; stages: Pick<ShipStage, "name" | "state" | "url">[] };
};

/** How long the agent has to verify a live deployment (`ship_verify`) before the ship stops waiting for it. */
export const SHIP_VERIFY_MS = 20 * 60_000;

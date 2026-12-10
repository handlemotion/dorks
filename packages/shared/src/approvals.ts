import { z } from "zod";
import { faceTraits, PALETTE_NAMES, type FaceMood, type FaceTraits } from "./face.ts";

// A dork configures itself from chat (docs/self-config.md): its name, face and colour, model and effort, standing instructions, the
// team's skills and MCP servers. What costs money, touches credentials or reaches other dorks asks the owner first on an approval card:
// Allow once, Always allow (a plain-words rule kept for this dork) or Deny. The rest applies at once and shows in its Details.

/** What asks first: a model or effort change (spend), and the team's skills and MCP servers (every dork gets them; servers hold keys). */
export const approvalKind = z.enum(["model", "skill", "connection"]);
export type ApprovalKind = z.infer<typeof approvalKind>;

/** The owner's answer on the card. */
export const approvalDecision = z.enum(["once", "always", "deny"]);
export type ApprovalDecision = z.infer<typeof approvalDecision>;

/** How a request ended: allowed (once or from now on), denied, or allowed but refused when applied; replaced by a newer one. */
export const approvalStatus = z.enum(["pending", "allowed", "always", "denied", "failed", "replaced"]);
export type ApprovalStatus = z.infer<typeof approvalStatus>;

/** Always allow, in plain words: the rule the owner keeps for this dork. */
export const APPROVAL_RULES: Record<ApprovalKind, string> = {
  model: "Change its own model and effort",
  skill: "Install and remove the team's skills",
  connection: "Add and remove the team's MCP servers",
};

/** What a dork changed about itself: in its Details, newest first. */
export const selfChangeKind = z.enum(["name", "face", "instructions", ...approvalKind.options]);
export type SelfChangeKind = z.infer<typeof selfChangeKind>;
export type SelfChange = { id: string; kind: SelfChangeKind; summary: string; status: ApprovalStatus | "applied"; at: number };

/** At most this many characters of standing instructions. */
export const MAX_INSTRUCTIONS = 4000;
export const MAX_DORK_NAME = 40;

/** Colours by name, lower case (the face palettes): "violet", "mint", "sunset", "lagoon", "iris" (lilac too), "citrus". */
export function colourIndex(name: string): number | undefined {
  const n = name.trim().toLowerCase();
  const i = PALETTE_NAMES.findIndex((p) => p.toLowerCase() === n);
  if (i >= 0) return i;
  if (n === "lilac" || n === "purple" || n === "lavender") return PALETTE_NAMES.indexOf("Iris");
  if (n === "green") return PALETTE_NAMES.indexOf("Mint");
  if (n === "red" || n === "orange" || n === "coral" || n === "pink") return PALETTE_NAMES.indexOf("Sunset");
  if (n === "blue" || n === "teal" || n === "aqua" || n === "cyan") return PALETTE_NAMES.indexOf("Lagoon");
  if (n === "yellow" || n === "lime") return PALETTE_NAMES.indexOf("Citrus");
  return undefined;
}

export type FaceWish = { palette?: number; glasses?: FaceTraits["glasses"]; mood?: FaceMood };

/**
 * A face seed (letters, digits, - and _) whose face has the traits asked for and differs from `current`: the face is drawn from its
 * seed, so a new look is a new seed. Tries `base-1`, `base-2`, …; every combination turns up within a few hundred tries.
 */
export function seedWithFace(base: string, wish: FaceWish, current?: string): string | undefined {
  const stem = base.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40) || "dork";
  for (let i = 1; i < 20_000; i++) {
    const seed = `${stem}-${i}`;
    if (seed === current) continue;
    const t = faceTraits(seed);
    if (wish.palette !== undefined && t.palette !== wish.palette) continue;
    if (wish.glasses !== undefined && t.glasses !== wish.glasses) continue;
    if (wish.mood !== undefined && t.mood !== wish.mood) continue;
    return seed;
  }
  return undefined;
}

export const FACE_GLASSES = ["none", "round", "big"] as const;

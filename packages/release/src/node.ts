import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { releaseNotes, releaseTitle } from "./index.ts";

export const CHANGELOG_PATH = fileURLToPath(new URL("../../../apps/desktop/CHANGELOG.md", import.meta.url));

const changelog = () => readFileSync(CHANGELOG_PATH, "utf8");
/** The release notes of `version` from the changelog on disk; null when it has no section for it. */
export const notesFor = (version: string) => releaseNotes(changelog(), version);
/** The title of `version` from the changelog on disk; null when it has no section for it. */
export const titleFor = (version: string) => releaseTitle(changelog(), version);

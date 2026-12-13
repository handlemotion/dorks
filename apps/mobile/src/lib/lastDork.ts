import { useEffect, useRef, useState } from "react";
import { readLaunchCache, writeLaunchCache } from "./launchCache";

const nameOf = (orgId: string) => `dork.${orgId}`;

function read(userId: string, orgId: string | undefined): string | undefined {
  const v = orgId ? readLaunchCache(userId, nameOf(orgId)) : undefined;
  return typeof v === "string" ? v : undefined;
}

/**
 * The current dork's id, remembered per account and workspace in the launch cache, so a relaunch opens on it. One since done, deleted
 * or from another workspace is simply not among `pages`, and the caller falls back to the first page (the primary).
 */
export function useCurrentDork(userId: string, org: { id: string } | undefined, pages: readonly { id: string }[]) {
  const orgId = org?.id;
  const [currentId, setCurrentId] = useState<string | undefined>(() => read(userId, orgId));
  const shown = useRef(orgId);
  useEffect(() => {
    if (shown.current === orgId) return;
    shown.current = orgId;
    setCurrentId(read(userId, orgId));
  }, [userId, orgId]);
  const listed = !!currentId && pages.some((d) => d.id === currentId);
  useEffect(() => {
    if (orgId && listed && currentId && shown.current === orgId) writeLaunchCache(userId, nameOf(orgId), currentId);
  }, [userId, orgId, listed, currentId]);
  return [currentId, setCurrentId] as const;
}

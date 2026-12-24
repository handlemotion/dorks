import { useDorks } from "@dorks/client/react";
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import { Portal, PortalHost } from "react-native-teleport";
import { SessionThread, type ActivePanel, type SessionThreadHandle } from "@/components/SessionThread";
import type { ThreadComposerLink } from "@/components/ThreadComposer";
import { isDork } from "@/lib/screenKind";
import type { ThreadInsets } from "@/lib/threadProtocol";
import { useWorkspace } from "@/lib/workspaces";

/** What a chat screen gives the thread it borrows: its chat, its composer, its room, whether it is on screen, and its handle. */
type Claim = {
  id: string;
  host: string;
  composer: ThreadComposerLink;
  insets?: ThreadInsets;
  focused: boolean;
  ref: RefObject<SessionThreadHandle | null>;
  onSelectSession?: (id: string) => void;
  onPanelChange?: (panel: ActivePanel) => void;
};
/** A loaded thread document: the chat it shows (the last one it was lent for) and the screen it is lent to, if any. */
type Slot = { key: number; session: string; claim?: Claim; at: number };

/** Loaded threads kept for the next chat once their screens close (each is a web content process). */
const SPARE = 1;
/** How long after launch the first spare thread starts loading, so it does not compete with the first screen. */
const PREWARM_MS = 2500;

type Pool = { claim: (claim: Claim) => void; update: (claim: Claim) => void; release: (host: string) => void };
const PoolContext = createContext<Pool | null>(null);

/**
 * Worker chats (chat/[id]) borrow their thread from here instead of loading a document of their own. Each thread is a WebView
 * rendered offscreen in a Portal; a chat screen claims one and react-native-teleport moves that same native view into the screen's
 * PortalHost (re-parenting, not a remount), so the document, its code and its connection stay loaded. A thread lent for another chat
 * switches to this one with a `session` message, as the pager's pages do; one lent for the same chat is already drawn. When the screen
 * closes, its thread moves back offscreen and waits for the next chat. One spare is loaded a moment after launch, on the most
 * recently active worker, so even the first chat opened is warm.
 */
export function ThreadPool({ children }: { children: ReactNode }) {
  const [slots, setSlots] = useState<Slot[]>([]);
  const next = useRef(0);
  const { width, height } = useWindowDimensions();
  const { target } = useWorkspace();
  const prewarm = useCallback((session: string) => setSlots((all) => (all.length ? all : [{ key: next.current++, session, at: Date.now() }])), []);

  const claim = useCallback((c: Claim) => {
    setSlots((all) => {
      const free = all.filter((s) => !s.claim);
      // A spare that already shows this chat, else the one used last; a new thread only when none is free.
      const slot = free.find((s) => s.session === c.id) ?? free.sort((a, b) => b.at - a.at)[0];
      if (slot) return all.map((s) => (s === slot ? { ...s, session: c.id, claim: c, at: Date.now() } : s));
      return [...all, { key: next.current++, session: c.id, claim: c, at: Date.now() }];
    });
  }, []);
  const update = useCallback((c: Claim) => {
    setSlots((all) => all.map((s) => (s.claim?.host === c.host ? { ...s, session: c.id, claim: c } : s)));
  }, []);
  const release = useCallback((host: string) => {
    setSlots((all) => {
      const freed = all.map((s) => (s.claim?.host === host ? { ...s, claim: undefined, at: Date.now() } : s));
      // Keep the most recently used spares, drop the rest.
      const spares = freed.filter((s) => !s.claim).sort((a, b) => b.at - a.at);
      const drop = new Set(spares.slice(SPARE));
      return freed.filter((s) => !drop.has(s));
    });
  }, []);
  const api = useMemo(() => ({ claim, update, release }), [claim, update, release]);

  return (
    <PoolContext.Provider value={api}>
      {children}
      {target && <Prewarm onReady={prewarm} />}
      <View style={s.offscreen}>
        {slots.map((slot) => (
          <Portal key={slot.key} hostName={slot.claim?.host} style={{ width, height }}>
            <SessionThread
              id={slot.session}
              ref={slot.claim?.ref}
              composer={slot.claim?.composer}
              insets={slot.claim?.insets}
              focused={!!slot.claim?.focused}
              onSelectSession={slot.claim?.onSelectSession}
              onPanelChange={slot.claim?.onPanelChange}
            />
          </Portal>
        ))}
      </View>
    </PoolContext.Provider>
  );
}

/** Loads the first spare thread a moment after launch, on the worker active last (the one most likely to be opened next). */
function Prewarm({ onReady }: { onReady: (session: string) => void }) {
  const dorks = useDorks();
  const likely = useMemo(() => dorks?.filter((d) => !d.archived && !isDork(d)).sort((a, b) => b.lastActivityAt - a.lastActivityAt)[0]?.id, [dorks]);
  const latest = useRef(likely);
  latest.current = likely;
  useEffect(() => {
    const timer = setTimeout(() => latest.current && onReady(latest.current), PREWARM_MS);
    return () => clearTimeout(timer);
  }, [onReady]);
  return null;
}

/**
 * The thread of a worker's chat screen, borrowed from the pool and drawn where this is laid out. Without a pool (none above it),
 * the screen loads a thread of its own.
 */
export function PooledThread(props: Omit<Claim, "host">) {
  const pool = useContext(PoolContext);
  const host = `thread-${useId()}`;
  const claim = { ...props, host };
  const latest = useRef(claim);
  latest.current = claim;
  useLayoutEffect(() => {
    if (!pool) return;
    pool.claim(latest.current);
    return () => pool.release(host);
  }, [pool, host]);
  const { id, composer, insets, focused, ref, onSelectSession, onPanelChange } = props;
  const top = insets?.top;
  const bottom = insets?.bottom;
  useEffect(() => {
    pool?.update(latest.current);
  }, [pool, id, composer, top, bottom, focused, ref, onSelectSession, onPanelChange]);
  if (!pool) return <SessionThread id={id} ref={ref} composer={composer} insets={insets} focused={focused} onSelectSession={onSelectSession} onPanelChange={onPanelChange} />;
  return <PortalHost name={host} style={s.fill} />;
}

const s = StyleSheet.create({
  // Loaded but out of sight: a thread waiting for a chat is laid out at the screen's size, above the top edge.
  offscreen: { position: "absolute", top: -10000, left: 0 },
  fill: { flex: 1 },
});

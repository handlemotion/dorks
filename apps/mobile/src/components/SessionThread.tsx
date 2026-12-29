import { uuid } from "expo";
import { Asset } from "expo-asset";
import * as Haptics from "expo-haptics";
import { fetch as expoFetch } from "expo/fetch";
import { useDorksClient } from "@dorks/client/react";
import { useRouter } from "expo-router";
import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type ComponentRef, type Ref } from "react";
import { AppState, Linking, Share, StyleSheet, Text, useColorScheme, View } from "react-native";
import { KeyboardController } from "react-native-keyboard-controller";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { Button } from "@/components/Button";
import { ImageViewer, type Rect, type ViewerImage } from "@/components/ImageViewer";
import { ShipSheet } from "@/components/ShipSheet";
import type { ThreadComposerLink, ThreadComposerRequest } from "@/components/ThreadComposer";
import type { ShipView } from "@dorks/shared";
import { setMessageMenu } from "@/lib/messageMenu";
import { closePhotoSheet } from "@/lib/photos";
import { downloadSharedFile } from "@/lib/sharedFiles";
import { threadBridge } from "@/lib/threadBridge";
import { threadNetwork } from "@/lib/threadNetwork";
import { clearPendingMessages, readPendingMessages } from "@/lib/pendingMessages";
import { hasTranscriptContent, readThreadPage, writeThreadPage } from "@/lib/threadPages";
import type { ThreadConfig, ThreadImage, ThreadInsets, ThreadRequest, ThreadResponse } from "@/lib/threadProtocol";
import { useColors } from "@/lib/theme";
import { useWorkspace } from "@/lib/workspaces";

// The bundle is generated from apps/web by prepare:thread, before Metro starts: the document, and the chunks it imports later.
const { threadModule } = require("../../assets/generated/threadModules.js") as { threadModule: (name: string) => [text: string, packed: boolean] | undefined };
let documentAsset: Promise<Asset> | undefined;
let resolvedDocumentUri: string | undefined;
const threadDocument = () =>
  (documentAsset ??= Asset.fromModule(require("../../assets/generated/thread.html") as number)
    .downloadAsync()
    .then((asset) => {
      if (asset.localUri) resolvedDocumentUri = asset.localUri;
      return asset;
    })
    .catch((e: unknown) => {
      documentAsset = undefined;
      throw e;
    }));
// Resolved as the app starts, not when the first thread mounts.
threadDocument().catch(() => {});

/** What the chat screen can tell the thread from outside it, such as the top rail's New tab. */
export type SessionThreadHandle = { send: (message: ThreadResponse) => void };

/**
 * One chat's thread document. `focused`: its screen is the one on top (the thread pauses what it does for a screen nobody sees). A
 * thread the pool lends (ThreadPool) gets another `id` when it is lent for another chat, and switches to it.
 */
export type ActivePanel = { key: string | null; title?: string };

export function SessionThread({
  id,
  ref,
  composer,
  insets,
  initialPanel,
  surface = "gradient",
  focused: isFocused,
  onSelectSession,
  onPanelChange,
}: {
  id: string;
  ref?: Ref<SessionThreadHandle>;
  composer?: ThreadComposerLink;
  insets?: ThreadInsets;
  /** When mounted inside the Right Panel, opens directly to this details panel. */
  initialPanel?: string;
  /** Background style of the thread document ("solid" for modal sheets below a native header). */
  surface?: "gradient" | "solid";
  focused: boolean;
  onSelectSession?: (id: string) => void;
  onPanelChange?: (panel: ActivePanel) => void;
}) {
  const { target, token, org, user } = useWorkspace();
  const client = useDorksClient();
  const c = useColors();
  const appearance: ThreadConfig["appearance"] = useColorScheme() === "dark" ? "dark" : "light";
  const router = useRouter();
  const view = useRef<WebView<object>>(null);
  const frame = useRef<ComponentRef<typeof View>>(null);
  const [viewer, setViewer] = useState<{ images: ViewerImage[]; index: number; origin?: Rect; preview?: { uri: string } } | null>(null);
  const [shipSheet, setShipSheet] = useState<ShipView | null>(null);
  const loaded = useRef(false);
  const focused = useRef(false);
  const latest = useRef({ id, appearance, insets });
  latest.current = { id, appearance, insets };
  // Batched per frame (threadBridge): a streamed reply or a fetch's head, chunks and end go in one script, not one each.
  const bridge = useMemo(() => threadBridge((script) => view.current?.injectJavaScript(script)), []);
  const emit = useCallback((message: ThreadResponse) => bridge.send(message), [bridge]);
  // The keyboard as last told, for a thread that reloads while it is up.
  const keyboard = useRef<Extract<ThreadResponse, { kind: "keyboard" }>>(undefined);
  useImperativeHandle(
    ref,
    () => ({
      send: (message) => {
        if (message.kind === "keyboard") keyboard.current = message;
        emit(message);
      },
    }),
    [emit],
  );
  const [config] = useState<ThreadConfig>(() => ({
    channel: uuid.v4(),
    session: id,
    // The row the app's list already has draws the thread's header and state at once; the thread reads the full one.
    dork: client.dorks(false).data?.find((d) => d.id === id),
    // The chat's newest page as the last visit read it, or initial user messages while a new cloud box starts up.
    ...seedFor(user.id, id),
    baseUrl: target!.baseUrl,
    realtimeUrl: target!.cloud.realtimeUrl,
    presence: target!.cloud.presence,
    appearance,
    insets,
    initialPanel,
    surface,
    org,
    user: { id: user.id, name: user.name, email: user.email },
  }));
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const net = useMemo(
    () =>
      threadNetwork(
        config.baseUrl,
        config.realtimeUrl,
        () => tokenRef.current,
        emit,
        expoFetch as unknown as typeof fetch,
        (session, body) => writeThreadPage(user.id, session, body),
      ),
    [config, emit, user.id],
  );
  useEffect(() => () => net.reset(), [net]);
  useEffect(() => net.prefetch(id), [net, id]);
  const [uri, setUri] = useState<string | undefined>(() => resolvedDocumentUri);
  const [failed, setFailed] = useState(false);
  const load = useCallback(() => {
    if (resolvedDocumentUri) {
      setUri(resolvedDocumentUri);
      return;
    }
    setFailed(false);
    void threadDocument().then(
      (asset) => (asset.localUri ? setUri(asset.localUri) : setFailed(true)),
      () => setFailed(true),
    );
  }, []);
  useEffect(load, [load]);

  useEffect(() => {
    if (loaded.current) {
      emit({
        kind: "session",
        id,
        dork: client.dorks(false).data?.find((d) => d.id === id),
        ...seedFor(user.id, id),
      });
    }
  }, [id, client, emit, user.id]);
  useEffect(() => {
    if (loaded.current) emit({ kind: "appearance", value: appearance });
  }, [appearance, emit]);
  const top = insets?.top ?? 0;
  const bottom = insets?.bottom ?? 0;
  const edgeBottom = insets?.edgeBottom;
  useEffect(() => {
    if (loaded.current) emit({ kind: "insets", value: edgeBottom !== undefined ? { top, bottom, edgeBottom } : { top, bottom } });
  }, [top, bottom, edgeBottom, emit]);
  const syncActive = useCallback(() => emit({ kind: "active", value: focused.current && AppState.currentState === "active" }), [emit]);
  useEffect(() => {
    const listener = AppState.addEventListener("change", syncActive);
    return () => listener.remove();
  }, [syncActive]);
  useEffect(() => {
    focused.current = isFocused;
    syncActive();
    if (!isFocused) setMessageMenu(false);
  }, [isFocused, syncActive]);
  // The chat the document draws, as its composer last said. A thread lent for another chat still shows that one for a moment after
  // it is told to switch (about a quarter of a second): it is covered in the thread's colour until it draws this one.
  const [drawn, setDrawn] = useState(id);
  const switching = drawn !== id;
  useEffect(() => {
    if (!switching) return;
    const timer = setTimeout(() => setDrawn(id), 1500);
    return () => clearTimeout(timer);
  }, [switching, id]);

  const openViewer = ({ images: list, index, origin, preview }: Extract<ThreadRequest, { kind: "images" }>) => {
    const images = viewerImages(list, config.baseUrl, token);
    if (!images || !Number.isInteger(index) || !images[index]) return;
    // The thread reports the thumbnail in its own coordinates; the viewer covers the whole screen.
    frame.current?.measureInWindow((x, y) =>
      setViewer({
        images,
        index,
        origin: origin && isRect(origin) ? { ...origin, x: origin.x + x, y: origin.y + y } : undefined,
        preview: typeof preview === "string" && preview.startsWith("data:image/") ? { uri: preview } : undefined,
      }),
    );
  };

  /** A shared file, downloaded with the workspace's credentials, in the share sheet (Save to Files, AirDrop, open in another app). */
  const openFile = async ({ file, name }: Extract<ThreadRequest, { kind: "file" }>) => {
    let url: string;
    try {
      url = await downloadSharedFile(config.baseUrl, token, file, name);
    } catch {
      return emit({ kind: "file", file, error: "Could not download the file" });
    }
    emit({ kind: "file", file });
    await Share.share({ url }).catch(() => {});
  };

  /** A chunk of the thread's code it imports for the first time (threadProtocol's `module`), or null for a name it does not have. */
  const sendModule = (name: unknown) => {
    const chunk = typeof name === "string" ? threadModule(name) : undefined;
    bridge.flush();
    view.current?.injectJavaScript(`window.__dorksModule?.(${JSON.stringify(name)},${JSON.stringify(chunk?.[0] ?? null)},${!!chunk?.[1]});true;`);
  };

  /** The thread (re)loaded: it learns its chat, look and room again. A reload (after a crash, Try again) starts the composer over, so a send in flight never gets its answer. */
  const onReady = () => {
    composer?.reset();
    setMessageMenu(false);
    loaded.current = true;
    const currentId = latest.current.id;
    emit({
      kind: "session",
      id: currentId,
      dork: client.dorks(false).data?.find((d) => d.id === currentId),
      ...seedFor(user.id, currentId),
    });
    emit({ kind: "appearance", value: latest.current.appearance });
    if (latest.current.insets) emit({ kind: "insets", value: latest.current.insets });
    if (keyboard.current) emit({ ...keyboard.current, duration: 0 });
    syncActive();
  };

  /** The composer's messages go to the native composer; the chat its state is for is the one the document now draws. */
  const toComposer = (message: ThreadComposerRequest) => {
    if (message.kind === "composer" && message.state) setDrawn(message.state.session);
    composer?.receive(message);
  };

  const openSession = (nextId: string | null) => {
    if (!nextId) return;
    if (onSelectSession) onSelectSession(nextId);
    else router.push({ pathname: "/chat/[id]", params: { id: nextId } });
  };

  const handlePanel = (session: string, key: string | null, title?: string) => {
    if (session === latest.current.id) onPanelChange?.({ key, title });
  };

  const onMessage = ({ nativeEvent: { data, url } }: WebViewMessageEvent) => {
    const message = parseThreadMessage(data, url, uri, config.channel);
    if (!message) return;
    if (isComposerRequest(message)) return toComposer(message);
    switch (message.kind) {
      case "ready":
        onReady();
        break;
      case "cancel":
        net.cancel(message.id);
        break;
      case "module":
        sendModule(message.name);
        break;
      case "fetch":
        void net.run(message);
        break;
      case "external":
        openExternal(message.url);
        break;
      case "dismissKeyboard":
        // The focused field's keyboard, whichever it is: Keyboard.dismiss only blurs React Native's own TextInput, not SwiftUI's field.
        void KeyboardController.dismiss();
        closePhotoSheet();
        break;
      case "haptic":
        triggerHaptic(message.style);
        break;
      case "session":
        openSession(message.id);
        break;
      case "panel":
        handlePanel(message.session, message.key, message.title);
        break;
      case "images":
        openViewer(message);
        break;
      case "file":
        void openFile(message);
        break;
      case "messageMenu":
        // UIKit's context menu lands with a firm tap as the preview lifts.
        if (message.open) void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
        setMessageMenu(message.open === true);
        break;
      case "ship":
        if (message.updateOnly) {
          setShipSheet((prev) => (prev && prev.number === message.ship.number && prev.sha === message.ship.sha ? message.ship : prev));
        } else {
          void KeyboardController.dismiss();
          setShipSheet(message.ship);
        }
        break;
      case "pendingCleared":
        clearPendingMessages(user.id, message.session);
        break;
    }
  };

  if (!uri) {
    return (
      <View style={s.center}>
        {failed && (
          <>
            <Text style={{ color: c.danger }}>Could not load the conversation.</Text>
            <Button size="sm" intent="outline" label="Try again" onPress={load} />
          </>
        )}
      </View>
    );
  }
  return (
    <View ref={frame} style={s.fill} collapsable={false}>
      {viewer && (
        <ImageViewer
          {...viewer}
          onShown={() => emit({ kind: "images", open: true })}
          onClosed={() => {
            emit({ kind: "images", open: false });
            setViewer(null);
          }}
        />
      )}
      <ShipSheet visible={!!shipSheet} ship={shipSheet ?? undefined} baseUrl={config.baseUrl} token={token} onClose={() => setShipSheet(null)} />
      <WebView<object>
        ref={view}
        source={{ uri }}
        style={s.webView}
        containerStyle={[s.webViewContainer, switching && s.hiddenWebView]}
        originWhitelist={["*"]}
        allowsLinkPreview={false}
        autoManageStatusBarEnabled={false}
        startInLoadingState
        // Transparent until loaded so the native top atmospheric chat gradient shows immediately.
        renderLoading={() => <View style={StyleSheet.absoluteFill} />}
        renderError={() => (
          <View style={s.center}>
            <Text style={{ color: c.danger }}>Could not load the conversation.</Text>
            <Button size="sm" intent="outline" label="Try again" onPress={() => view.current?.reload()} />
          </View>
        )}
        automaticallyAdjustContentInsets={false}
        // The page never scrolls (the thread's own panes do), and the host sizes it: no safe-area or keyboard inset from the scroll view.
        contentInsetAdjustmentBehavior="never"
        scrollEnabled={false}
        bounces={false}
        keyboardDisplayRequiresUserAction
        // No form-assist bar (arrows and check) above the keyboard for the thread's own fields (a side chat's, a search).
        hideKeyboardAccessoryView
        injectedJavaScriptBeforeContentLoaded={`window.__DORKS_PHONE__=${JSON.stringify(config)};true;`}
        onMessage={onMessage}
        onShouldStartLoadWithRequest={(request) => {
          if (!request.isTopFrame) return true;
          const local = request.url === uri;
          if (!local && request.navigationType === "click") openExternal(request.url);
          return local;
        }}
        onOpenWindow={({ nativeEvent }) => openExternal(nativeEvent.targetUrl)}
        onContentProcessDidTerminate={() => {
          loaded.current = false;
          setMessageMenu(false);
          bridge.clear();
          composer?.reset();
          net.reset();
          view.current?.reload();
        }}
      />
    </View>
  );
}

function triggerHaptic(style?: "light" | "medium" | "selection" | "success") {
  if (style === "success") void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  else if (style === "selection") void Haptics.selectionAsync();
  else if (style === "medium") void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
  else void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
}

function seedFor(userId: string, sessionId: string) {
  const page = readThreadPage(userId, sessionId);
  if (hasTranscriptContent(page)) {
    clearPendingMessages(userId, sessionId);
    return { page, pending: undefined };
  }
  return { page, pending: readPendingMessages(userId, sessionId) };
}

const COMPOSER_KINDS = new Set<string>(["composer", "draft", "sent", "focusComposer", "scroll"] satisfies ThreadComposerRequest["kind"][]);
const isComposerRequest = (message: ThreadRequest): message is ThreadComposerRequest => COMPOSER_KINDS.has(message.kind);

function parseThreadMessage(data: string, url: string, expectedUri: string | undefined, channel: string): (ThreadRequest & { channel: string }) | null {
  if (url !== expectedUri) return null;
  try {
    const parsed = JSON.parse(data) as ThreadRequest & { channel: string };
    return parsed?.channel === channel ? parsed : null;
  } catch {
    return null;
  }
}

/** The thread's images as the viewer loads them: web and inline images only, and the account's token only for the workspace's own. */
function viewerImages(list: unknown, baseUrl: string, token: string): ViewerImage[] | null {
  if (!Array.isArray(list) || list.length === 0 || list.length > 2000) return null;
  const api = new URL(`${baseUrl}/api/`);
  const source = (uri: unknown) => {
    if (typeof uri !== "string") return null;
    if (uri.startsWith("data:image/")) return { uri };
    let url: URL;
    try {
      url = new URL(uri);
    } catch {
      return null;
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    const workspace = url.origin === api.origin && url.pathname.startsWith(api.pathname);
    return workspace ? { uri, headers: { authorization: `Bearer ${token}` } } : { uri };
  };
  const images: ViewerImage[] = [];
  for (const item of list as Partial<ThreadImage>[]) {
    const main = source(item?.src);
    if (!main) return null;
    const size = (n: unknown) => (typeof n === "number" && n > 0 && Number.isFinite(n) ? n : undefined);
    images.push({ source: main, placeholder: source(item.thumb) ?? undefined, alt: typeof item.alt === "string" ? item.alt : "", width: size(item.width), height: size(item.height) });
  }
  return images;
}

function isRect(r: unknown): r is Rect {
  const o = r as Rect;
  return !!o && [o.x, o.y, o.width, o.height].every((n) => typeof n === "number" && Number.isFinite(n)) && o.width > 0 && o.height > 0;
}

function openExternal(url: string) {
  if (/^(https?:\/\/|mailto:)/i.test(url)) void Linking.openURL(url).catch(() => {});
}

const s = StyleSheet.create({
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12 },
  fill: { flex: 1 },
  webView: { flex: 1, backgroundColor: "transparent" },
  webViewContainer: { backgroundColor: "transparent" },
  hiddenWebView: { opacity: 0 },
});

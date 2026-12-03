import { uuid } from "expo";
import { Asset } from "expo-asset";
import { fetch as expoFetch } from "expo/fetch";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, AppState, Linking, StyleSheet, Text, useColorScheme, View } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { Button } from "@/components/Button";
import { useDictation } from "@/lib/dictation";
import { threadNetwork } from "@/lib/threadNetwork";
import type { ThreadConfig, ThreadRequest, ThreadResponse } from "@/lib/threadProtocol";
import { useColors } from "@/lib/theme";
import { useWorkspace } from "@/lib/workspaces";

// The bundle is generated from apps/web by prepare:thread, before Metro starts.
const threadDocument = () => Asset.fromModule(require("../../assets/generated/thread.html") as number).downloadAsync();

export function SessionThread({ id }: { id: string }) {
  const [uri, setUri] = useState<string>();
  const [failed, setFailed] = useState(false);
  const c = useColors();
  const load = () => {
    setFailed(false);
    void threadDocument().then(
      (asset) => (asset.localUri ? setUri(asset.localUri) : setFailed(true)),
      () => setFailed(true),
    );
  };
  useEffect(load, []);
  if (!uri) {
    return (
      <View style={s.center}>
        {failed ? (
          <>
            <Text style={{ color: c.danger }}>Could not load the conversation.</Text>
            <Button size="sm" intent="outline" label="Try again" onPress={load} />
          </>
        ) : (
          <ActivityIndicator color={c.muted} />
        )}
      </View>
    );
  }
  return <ThreadWebView id={id} uri={uri} />;
}

function ThreadWebView({ id, uri }: { id: string; uri: string }) {
  const { target, token, org, user } = useWorkspace();
  const c = useColors();
  const appearance: ThreadConfig["appearance"] = useColorScheme() === "dark" ? "dark" : "light";
  const router = useRouter();
  const view = useRef<WebView<object>>(null);
  const loaded = useRef(false);
  const focused = useRef(false);
  const latest = useRef({ id, appearance });
  latest.current = { id, appearance };
  const emit = useCallback((message: ThreadResponse) => view.current?.injectJavaScript(`window.receiveDorksPhoneMessage?.(${JSON.stringify(message)});true;`), []);
  const dictation = useDictation(
    (text) => emit({ kind: "dictation", text }),
    (error) => emit({ kind: "dictation", error }),
  );
  const cancelDictation = dictation.cancel;
  useEffect(() => cancelDictation, [id, cancelDictation]);
  useEffect(() => {
    if (loaded.current) emit({ kind: "dictation", active: dictation.active });
  }, [dictation.active, emit]);
  const [config] = useState<ThreadConfig>(() => ({
    channel: uuid.v4(),
    session: id,
    baseUrl: target!.baseUrl,
    realtimeUrl: target!.cloud.realtimeUrl,
    presence: target!.cloud.presence,
    appearance,
    org,
    user: { id: user.id, name: user.name, email: user.email },
  }));
  const net = useMemo(() => threadNetwork(config.baseUrl, config.realtimeUrl, token, emit, expoFetch as unknown as typeof fetch), [config, token, emit]);
  useEffect(() => net.reset, [net]);
  useEffect(() => {
    if (loaded.current) emit({ kind: "session", id });
  }, [id, emit]);
  useEffect(() => {
    if (loaded.current) emit({ kind: "appearance", value: appearance });
  }, [appearance, emit]);
  const syncActive = useCallback(() => emit({ kind: "active", value: focused.current && AppState.currentState === "active" }), [emit]);
  useEffect(() => {
    const listener = AppState.addEventListener("change", syncActive);
    return () => listener.remove();
  }, [syncActive]);
  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      syncActive();
      return () => {
        focused.current = false;
        cancelDictation();
        syncActive();
      };
    }, [cancelDictation, syncActive]),
  );

  const onMessage = ({ nativeEvent: { data, url } }: WebViewMessageEvent) => {
    if (url !== uri) return;
    let message: ThreadRequest & { channel: string };
    try {
      message = JSON.parse(data);
    } catch {
      return;
    }
    if (message?.channel !== config.channel) return;
    switch (message.kind) {
      case "ready":
        loaded.current = true;
        emit({ kind: "session", id: latest.current.id });
        emit({ kind: "appearance", value: latest.current.appearance });
        syncActive();
        break;
      case "cancel":
        net.cancel(message.id);
        break;
      case "fetch":
        void net.run(message);
        break;
      case "external":
        openExternal(message.url);
        break;
      case "dictation":
        if (message.action === "cancel") dictation.cancel();
        if (message.action === "stop") dictation.stop();
        if (message.action === "start" && focused.current && AppState.currentState === "active") void dictation.start();
        break;
      case "session":
        router.push({ pathname: "/chat/[id]", params: { id: message.id } });
        break;
    }
  };

  return (
    <WebView<object>
      ref={view}
      source={{ uri }}
      originWhitelist={["*"]}
      allowsLinkPreview={false}
      autoManageStatusBarEnabled={false}
      startInLoadingState
      renderLoading={() => (
        <View style={[StyleSheet.absoluteFill, s.center, { backgroundColor: c.background }]}>
          <ActivityIndicator color={c.muted} />
        </View>
      )}
      renderError={() => (
        <View style={s.center}>
          <Text style={{ color: c.danger }}>Could not load the conversation.</Text>
          <Button size="sm" intent="outline" label="Try again" onPress={() => view.current?.reload()} />
        </View>
      )}
      automaticallyAdjustContentInsets={false}
      bounces={false}
      keyboardDisplayRequiresUserAction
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
        cancelDictation();
        net.reset();
        view.current?.reload();
      }}
    />
  );
}

function openExternal(url: string) {
  if (/^(https?:\/\/|mailto:)/i.test(url)) void Linking.openURL(url).catch(() => {});
}

const s = StyleSheet.create({ center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12 } });

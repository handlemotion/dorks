import * as Haptics from "expo-haptics";
import { Image } from "expo-image";
import * as ImagePicker from "expo-image-picker";
import { Button, Host, Menu, RNHostView } from "@expo/ui/swift-ui";
import { accessibilityLabel } from "@expo/ui/swift-ui/modifiers";
import Mic from "lucide-react-native/icons/mic";
import Plus from "lucide-react-native/icons/plus";
import Square from "lucide-react-native/icons/square";
import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState, type ComponentRef, type ReactNode } from "react";
import { ActionSheetIOS, ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { Icon, SendArrow } from "@/components/Icon";
import { errorText } from "@/lib/format";
import { uploadImage } from "@/lib/images";
import { useWorkspace } from "@/lib/workspaces";
import { useDictation } from "@/lib/dictation";
import { composerControl, radius, type as size, useColors } from "@/lib/theme";

type Attachment = { key: string; uri: string; name: string; id?: string; failed?: boolean };

const { height: ACTION_SIZE, sendWidth: SEND_WIDTH, target: ACTION_TARGET } = composerControl;

/** The message with its images, the way the desktop writes it: `![name](dorks-image:<id>)` after the text. */
const withImages = (text: string, images: Attachment[]) =>
  [text.trim(), ...images.filter((i) => i.id).map((i) => `![${i.name.replace(/[[\]\n]/g, " ")}](dorks-image:${i.id})`)].filter(Boolean).join("\n\n");

/**
 * While a turn runs, a tap sends now (steering it) and a long press offers to queue it.
 */
export function Composer({
  busy,
  onSend,
  onQueue,
  onStop,
  above,
  menu,
  modelMenu,
  placeholder = "Ask anything",
  focusKey,
}: {
  busy: boolean;
  onSend: (message: string) => Promise<unknown>;
  onQueue?: (message: string) => Promise<unknown>;
  onStop?: () => void;
  above?: ReactNode;
  /** Native submenus (@expo/ui/swift-ui) after Photos. */
  menu?: ReactNode;
  modelMenu: ReactNode;
  placeholder?: string;
  /** Focuses the field whenever it changes (after the first render). */
  focusKey?: unknown;
}) {
  const c = useColors();
  const { target, token } = useWorkspace();
  const [text, setText] = useState("");
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  useEffect(() => {
    if (focusKey !== undefined) input.current?.focus();
  }, [focusKey]);
  const [images, setImages] = useState<Attachment[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  const {
    active: dictating,
    start: startDictation,
    stop: stopDictation,
    cancel: cancelDictation,
  } = useDictation((phrase) => setText((draft) => [draft.trimEnd(), phrase].filter(Boolean).join(" ")), setError);
  useFocusEffect(useCallback(() => cancelDictation, [cancelDictation]));
  const uploading = images.some((i) => !i.id && !i.failed);
  const ready = (text.trim().length > 0 || images.some((i) => i.id)) && !uploading && !sending && !dictating;

  async function pick() {
    if (!target) return;
    const picked = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], allowsMultipleSelection: true, selectionLimit: 6, quality: 0.85 });
    if (picked.canceled) return;
    const added = picked.assets.map((a, n) => ({ key: `${Date.now()}-${n}`, uri: a.uri, name: a.fileName ?? "Image", mime: a.mimeType ?? "image/jpeg" }));
    setImages((xs) => [...xs, ...added.map(({ mime: _mime, ...a }) => a)]);
    for (const a of added) {
      uploadImage(target.baseUrl, token, a.uri, a.mime).then(
        (id) => setImages((xs) => xs.map((x) => (x.key === a.key ? { ...x, id } : x))),
        (e) => {
          setError(errorText(e));
          setImages((xs) => xs.map((x) => (x.key === a.key ? { ...x, failed: true } : x)));
        },
      );
    }
  }

  async function deliver(how: (message: string) => Promise<unknown>) {
    cancelDictation();
    const message = withImages(text, images);
    setSending(true);
    setError(undefined);
    setText("");
    setImages([]);
    try {
      await how(message);
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    } catch (e) {
      // Put the failed draft back without dropping what was typed or attached while it was sending.
      setText((now) => (now.trim() ? `${text}\n${now}` : text));
      setImages((now) => [...images, ...now]);
      setError(errorText(e));
    } finally {
      setSending(false);
    }
  }

  const queueMenu = () => {
    if (!onQueue || !ready) return;
    ActionSheetIOS.showActionSheetWithOptions({ options: ["Queue", "Cancel"], cancelButtonIndex: 1 }, (i) => i === 0 && void deliver(onQueue));
  };

  const stop = busy && !ready && !sending ? onStop : undefined;
  const disabled = !stop && !ready;
  return (
    <View style={s.root}>
      {above}
      {error && <Text style={[s.error, { color: c.danger }]}>{error}</Text>}
      <View style={[s.composer, { backgroundColor: c.surface, borderColor: c.border }]}>
        {images.length > 0 && (
          <View style={s.images}>
            {images.map((i) => (
              <Pressable key={i.key} onPress={() => setImages((xs) => xs.filter((x) => x.key !== i.key))} accessibilityLabel={`Remove ${i.name}`}>
                <Image source={{ uri: i.uri }} style={[s.thumb, { opacity: i.id ? 1 : 0.5, borderColor: i.failed ? c.danger : "transparent" }]} />
              </Pressable>
            ))}
          </View>
        )}
        <TextInput
          ref={input}
          value={text}
          onChangeText={setText}
          placeholder={placeholder}
          placeholderTextColor={c.muted}
          accessibilityLabel="Message"
          multiline
          style={[s.input, { color: c.text }]}
        />
        <View style={s.actions}>
          <View style={s.controlGroup}>
            <Host matchContents>
              <Menu
                modifiers={[accessibilityLabel("Composer options")]}
                label={
                  <RNHostView matchContents>
                    <View style={s.actionTarget}>
                      <View style={[s.action, { backgroundColor: c.fill }]}>
                        <Icon icon={Plus} size={16} color={c.text} />
                      </View>
                    </View>
                  </RNHostView>
                }
              >
                <Button label="Photos" onPress={() => void pick()} />
                {menu}
              </Menu>
            </Host>
            <Host matchContents>{modelMenu}</Host>
          </View>
          <View style={s.controlGroup}>
            <Pressable
              onPress={() => {
                if (dictating) stopDictation();
                else {
                  setError(undefined);
                  void startDictation();
                }
              }}
              disabled={sending}
              accessibilityRole="button"
              accessibilityLabel={dictating ? "Stop dictation" : "Start dictation"}
              accessibilityState={{ selected: dictating, disabled: sending }}
              style={s.actionTarget}
            >
              <View style={[s.action, s.outline, { borderColor: dictating ? c.muted : c.border }]}>
                <Icon icon={Mic} size={16} color={dictating ? c.text : c.muted} />
              </View>
            </Pressable>
            <SendButton disabled={disabled} sending={sending} stopping={!!stop} onPress={() => (stop ? stop() : void deliver(onSend))} onLongPress={busy && onQueue ? queueMenu : undefined} />
          </View>
        </View>
      </View>
    </View>
  );
}

function SendButton({ disabled, sending, stopping, onPress, onLongPress }: { disabled: boolean; sending: boolean; stopping: boolean; onPress: () => void; onLongPress?: () => void }) {
  const c = useColors();
  return (
    <Pressable
      disabled={disabled}
      onPress={onPress}
      onLongPress={onLongPress}
      accessibilityRole="button"
      accessibilityLabel={stopping ? "Stop" : "Send"}
      accessibilityState={{ disabled, busy: sending }}
      style={s.actionTarget}
    >
      <View style={[s.action, s.send, { backgroundColor: disabled ? c.selected : c.text }]}>
        {sending ? (
          <ActivityIndicator size="small" color={c.muted} />
        ) : (
          <View style={disabled ? s.disabledIcon : undefined}>
            {stopping ? <Icon icon={Square} size={12} color={c.surface} fill /> : <SendArrow size={16} color={disabled ? c.muted : c.surface} />}
          </View>
        )}
      </View>
    </Pressable>
  );
}

const s = StyleSheet.create({
  root: { paddingHorizontal: 16, paddingBottom: 6, gap: 8 },
  composer: { borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 7, paddingTop: 6, paddingBottom: 3 },
  input: { fontSize: size.message, lineHeight: 22, minHeight: 40, maxHeight: 160, paddingHorizontal: 8, paddingVertical: 9, textAlign: "left" },
  actions: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  controlGroup: { flexDirection: "row", alignItems: "center" },
  actionTarget: { width: ACTION_TARGET, height: ACTION_TARGET, alignItems: "center", justifyContent: "center" },
  action: { width: ACTION_SIZE, height: ACTION_SIZE, borderRadius: ACTION_SIZE / 2, alignItems: "center", justifyContent: "center" },
  outline: { borderWidth: 1 },
  send: { width: SEND_WIDTH },
  disabledIcon: { opacity: 0.7 },
  images: { flexDirection: "row", flexWrap: "wrap", gap: 6, padding: 6 },
  thumb: { width: 56, height: 56, borderRadius: radius.control, borderWidth: 1 },
  error: { fontSize: size.small, paddingHorizontal: 8 },
});

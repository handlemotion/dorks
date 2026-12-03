import * as Haptics from "expo-haptics";
import { Image } from "expo-image";
import * as ImagePicker from "expo-image-picker";
import { Button, Host, Image as UIImage, Menu } from "@expo/ui/swift-ui";
import { accessibilityLabel, background, contentShape, font, frame, shapes } from "@expo/ui/swift-ui/modifiers";
import { SymbolView } from "expo-symbols";
import { useFocusEffect } from "expo-router";
import { useCallback, useState, type ReactNode } from "react";
import { ActionSheetIOS, ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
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
}: {
  busy: boolean;
  onSend: (message: string) => Promise<unknown>;
  onQueue?: (message: string) => Promise<unknown>;
  onStop?: () => void;
  above?: ReactNode;
  /** Native submenus (@expo/ui/swift-ui) after Photos. */
  menu?: ReactNode;
  modelMenu: ReactNode;
}) {
  const c = useColors();
  const { target, token } = useWorkspace();
  const [text, setText] = useState("");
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
        <TextInput value={text} onChangeText={setText} placeholder="Ask anything" placeholderTextColor={c.muted} accessibilityLabel="Message" multiline style={[s.input, { color: c.text }]} />
        <View style={s.actions}>
          <View style={s.controlGroup}>
            <Host matchContents>
              <Menu
                modifiers={[accessibilityLabel("Composer options")]}
                label={
                  <UIImage
                    systemName="plus"
                    color={c.text}
                    modifiers={[
                      font({ size: 17, weight: "light" }),
                      frame({ width: ACTION_SIZE, height: ACTION_SIZE }),
                      background(c.fill, shapes.circle()),
                      frame({ width: ACTION_TARGET, height: ACTION_TARGET }),
                      contentShape(shapes.rectangle()),
                    ]}
                  />
                }
              >
                <Button label="Photos" systemImage="photo.on.rectangle" onPress={() => void pick()} />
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
                <SymbolView name={dictating ? "mic.fill" : "mic"} size={15} tintColor={dictating ? c.text : c.muted} />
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
          <SymbolView
            name={stopping ? "stop.fill" : "arrow.up"}
            size={stopping ? 13 : 17}
            weight={stopping ? "semibold" : "regular"}
            tintColor={disabled ? c.muted : c.surface}
            style={disabled ? s.disabledIcon : undefined}
          />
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

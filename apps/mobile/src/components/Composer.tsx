import * as Haptics from "expo-haptics";
import { Image } from "expo-image";
import * as ImagePicker from "expo-image-picker";
import { Button, Host, Menu, RNHostView } from "@expo/ui/swift-ui";
import { accessibilityLabel } from "@expo/ui/swift-ui/modifiers";
import Plus from "lucide-react-native/icons/plus";
import Square from "lucide-react-native/icons/square";
import { useEffect, useRef, useState, type ComponentRef, type ReactNode } from "react";
import { ActionSheetIOS, ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import { KeyboardController, useKeyboardState } from "react-native-keyboard-controller";
import { Icon, SendArrow } from "@/components/Icon";
import { errorText } from "@/lib/format";
import { uploadImage } from "@/lib/images";
import { useWorkspace } from "@/lib/workspaces";
import { composerControl, radius, type as size, useColors } from "@/lib/theme";

type Attachment = { key: string; uri: string; name: string; id?: string; failed?: boolean };

/** An image of the message, uploaded: the id its markdown names. */
export type SentImage = { id: string; name: string };

/** What a send carries besides the whole message: the text as typed and the uploaded images. */
export type ComposerParts = { text: string; images: SentImage[] };

/** Sends the message; resolving `false` means the owner did not send it and says why itself (the images stay attached). */
type Deliver = (message: string, parts: ComposerParts) => Promise<unknown>;

const { height: ACTION_SIZE, sendWidth: SEND_WIDTH, target: ACTION_TARGET } = composerControl;

const INPUT_MAX = 160;
const INPUT_PAD = 9;

/** The message with its images, the way the desktop writes it: `![name](dorks-image:<id>)` after the text. */
const withImages = (text: string, images: SentImage[]) => [text.trim(), ...images.map((i) => `![${i.name.replace(/[[\]\n]/g, " ")}](dorks-image:${i.id})`)].filter(Boolean).join("\n\n");

/**
 * The message box of home and of a chat. While a turn runs, a tap sends now (steering it) and a long press offers to queue it. With
 * the keyboard up, a downward drag on the box puts it away: from anywhere on it while the text fits, from the row under the text once
 * the text scrolls (a drag in the text scrolls it then). A tap or a long press never moves far enough to count as a drag.
 */
export function Composer({
  busy,
  onSend,
  onQueue,
  onStop,
  above,
  modelMenu,
  placeholder = "Ask anything",
  focusKey,
  text: ownedText,
  onChangeText,
  error: ownerError,
  disabled = false,
  canSendEmpty = false,
  accent,
}: {
  busy: boolean;
  onSend: Deliver;
  onQueue?: Deliver;
  onStop?: () => void;
  above?: ReactNode;
  modelMenu: ReactNode;
  placeholder?: string;
  /** Focuses the field whenever it changes (after the first render). */
  focusKey?: unknown;
  /** The draft, when its owner keeps it (a chat's lives in its thread, which also writes into it). The owner puts back a refused one. */
  text?: string;
  onChangeText?: (text: string) => void;
  /** The owner's own error (a refused message, a failed stop), shown where the box's are. */
  error?: string;
  /** Nothing can be sent for now; the field still takes a draft. */
  disabled?: boolean;
  /** A message can go with an empty field (the owner adds what it carries, such as a reply's note). */
  canSendEmpty?: boolean;
  /** Send's colour: a dork's own (its bubbles' colour in the thread); without one, ink. */
  accent?: string;
}) {
  const c = useColors();
  const { target, token } = useWorkspace();
  const [localText, setLocalText] = useState("");
  const owned = ownedText !== undefined;
  const text = owned ? ownedText : localText;
  const setText = (next: string) => (onChangeText ? onChangeText(next) : setLocalText(next));
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  useEffect(() => {
    if (focusKey !== undefined) input.current?.focus();
  }, [focusKey]);
  const [images, setImages] = useState<Attachment[]>([]);
  const [sending, setSending] = useState(false);
  const [localError, setLocalError] = useState<string>();
  const uploading = images.some((i) => !i.id && !i.failed);
  const uploaded = images.filter((i): i is Attachment & SentImage => !!i.id).map(({ id, name }) => ({ id, name }));
  const ready = (text.trim().length > 0 || uploaded.length > 0 || canSendEmpty) && !uploading && !sending && !disabled;
  const dismiss = useDismissDrag();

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
          setLocalError(errorText(e));
          setImages((xs) => xs.map((x) => (x.key === a.key ? { ...x, failed: true } : x)));
        },
      );
    }
  }

  async function deliver(how: Deliver) {
    const sentText = text;
    const sentImages = images;
    setSending(true);
    setLocalError(undefined);
    setText("");
    setImages([]);
    // Put the images back without dropping any attached while it was sending; the text too, unless its owner does.
    const restore = () => {
      setImages((now) => [...sentImages, ...now]);
      if (!owned) setLocalText((now) => (now.trim() ? `${sentText}\n${now}` : sentText));
    };
    try {
      if ((await how(withImages(sentText, uploaded), { text: sentText, images: uploaded })) === false) restore();
      else void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    } catch (e) {
      restore();
      setLocalError(errorText(e));
    } finally {
      setSending(false);
    }
  }

  const queueMenu = () => {
    if (!onQueue || !ready) return;
    ActionSheetIOS.showActionSheetWithOptions({ options: ["Queue", "Cancel"], cancelButtonIndex: 1 }, (i) => i === 0 && void deliver(onQueue));
  };

  const stop = busy && !ready && !sending ? onStop : undefined;
  const sendDisabled = !stop && !ready;
  const shownError = localError || ownerError;
  return (
    <View style={s.root}>
      {above}
      {shownError && <Text style={[s.error, { color: c.danger }]}>{shownError}</Text>}
      <GestureDetector gesture={dismiss.gesture}>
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
            onLayout={dismiss.onFieldLayout}
            onContentSizeChange={dismiss.onFieldContentSize}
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
                </Menu>
              </Host>
              {modelMenu && <Host matchContents>{modelMenu}</Host>}
            </View>
            <SendButton
              accent={accent}
              disabled={sendDisabled}
              sending={sending}
              stopping={!!stop}
              onPress={() => (stop ? stop() : void deliver(onSend))}
              onLongPress={busy && onQueue ? queueMenu : undefined}
            />
          </View>
        </View>
      </GestureDetector>
    </View>
  );
}

/**
 * A downward drag on the box that puts the keyboard away, only while it is up. It starts past a 12pt drag down and gives up on a drag
 * up or sideways, so taps, long presses and text selection go to the field and buttons. Once the text is taller than the field, the
 * field scrolls it, and only the part of the box under the field starts the drag.
 */
function useDismissDrag() {
  const keyboard = useKeyboardState((state) => state.isVisible);
  const [fieldBottom, setFieldBottom] = useState(0);
  const [scrolls, setScrolls] = useState(false);
  const gesture = usePanGesture({
    enabled: keyboard,
    runOnJS: true,
    activeOffsetY: 12,
    failOffsetY: -8,
    failOffsetX: [-16, 16],
    hitSlop: { top: scrolls ? -fieldBottom : 0 },
    onActivate: () => void KeyboardController.dismiss(),
  });
  return {
    gesture,
    onFieldLayout: ({ nativeEvent: { layout } }: { nativeEvent: { layout: { y: number; height: number } } }) => setFieldBottom(layout.y + layout.height),
    onFieldContentSize: ({ nativeEvent: { contentSize } }: { nativeEvent: { contentSize: { height: number } } }) => setScrolls(contentSize.height > INPUT_MAX - 2 * INPUT_PAD),
  };
}

function SendButton({
  accent,
  disabled,
  sending,
  stopping,
  onPress,
  onLongPress,
}: {
  accent?: string;
  disabled: boolean;
  sending: boolean;
  stopping: boolean;
  onPress: () => void;
  onLongPress?: () => void;
}) {
  const c = useColors();
  // A dork's colours are deep in light and dark mode alike: white reads on each.
  const on = accent ? "#ffffff" : c.surface;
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
      <View style={[s.action, s.send, { backgroundColor: disabled ? c.selected : (accent ?? c.text) }]}>
        {sending ? (
          <ActivityIndicator size="small" color={c.muted} />
        ) : (
          <View style={disabled ? s.disabledIcon : undefined}>{stopping ? <Icon icon={Square} size={12} color={on} fill /> : <SendArrow size={16} color={disabled ? c.muted : on} />}</View>
        )}
      </View>
    </Pressable>
  );
}

const s = StyleSheet.create({
  root: { paddingHorizontal: 16, paddingBottom: 6, gap: 8 },
  composer: { borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 7, paddingTop: 6, paddingBottom: 3 },
  input: { fontSize: size.message, lineHeight: 22, minHeight: 40, maxHeight: INPUT_MAX, paddingHorizontal: 8, paddingVertical: INPUT_PAD, textAlign: "left" },
  actions: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  controlGroup: { flexDirection: "row", alignItems: "center" },
  actionTarget: { width: ACTION_TARGET, height: ACTION_TARGET, alignItems: "center", justifyContent: "center" },
  action: { width: ACTION_SIZE, height: ACTION_SIZE, borderRadius: ACTION_SIZE / 2, alignItems: "center", justifyContent: "center" },
  send: { width: SEND_WIDTH },
  disabledIcon: { opacity: 0.7 },
  images: { flexDirection: "row", flexWrap: "wrap", gap: 6, padding: 6 },
  thumb: { width: 56, height: 56, borderRadius: radius.control, borderWidth: 1 },
  error: { fontSize: size.small, paddingHorizontal: 8 },
});

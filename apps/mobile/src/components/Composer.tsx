import * as Haptics from "expo-haptics";
import { Image } from "expo-image";
import * as ImagePicker from "expo-image-picker";
import { Button, HStack, Host, TextField, useNativeState, type TextFieldRef } from "@expo/ui/swift-ui";
import {
  accessibilityLabel,
  background,
  buttonBorderShape,
  buttonStyle,
  disabled as disabledModifier,
  glassEffect,
  labelStyle,
  lineLimit,
  onLongPressGesture,
  padding,
  shapes,
  tint,
} from "@expo/ui/swift-ui/modifiers";
import Plus from "lucide-react-native/icons/plus";
import TriangleAlert from "lucide-react-native/icons/triangle-alert";
import X from "lucide-react-native/icons/x";
import { useEffect, useRef, useState, type ComponentRef } from "react";
import { ActionSheetIOS, ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { GLASS_CIRCLE, GlassSurface, Glyph, LIQUID } from "@/components/Glass";
import { GlassMenu } from "@/components/GlassMenu";
import { SendButton } from "@/components/SendButton";
import { errorText } from "@/lib/format";
import { uploadImage } from "@/lib/images";
import { useWorkspace } from "@/lib/workspaces";
import { type as size, useColors } from "@/lib/theme";

type Attachment = { key: string; uri: string; name: string; mime: string; id?: string; failed?: boolean };

/** An image of the message, uploaded: the id its markdown names. */
export type SentImage = { id: string; name: string };

/** An image still uploading as its message goes (`sendsWhileUploading`): `upload` resolves its id. */
export type UploadingImage = { key: string; uri: string; name: string; mime: string; upload: Promise<string> };

/** What a send carries besides the whole message: the text as typed and its images (uploaded, or on their way). */
export type ComposerParts = { text: string; images: (SentImage | UploadingImage)[] };

/** Sends the message; resolving `false` means the owner did not send it and says why itself (the images stay attached). */
type Deliver = (message: string, parts: ComposerParts) => Promise<unknown>;

const INPUT_MAX = 160;
const INPUT_PAD = 9;
/** An attached image's thumbnail, square. */
const THUMB = 64;
/** How far an attachment's remove badge hangs past the thumbnail's top and right edges. */
const BADGE_OUT = 7;

/** The message with its images, the way the desktop writes it: `![name](dorks-image:<id>)` after the text. */
const withImages = (text: string, images: SentImage[]) => [text.trim(), ...images.map((i) => `![${i.name.replace(/[[\]\n]/g, " ")}](dorks-image:${i.id})`)].filter(Boolean).join("\n\n");

/**
 * The message box of home and of a chat. While a turn runs, a tap sends now (steering it) and a long press offers to queue it. A drag
 * in the field scrolls its text; the keyboard goes when the thread is dragged down (ChatPage, the thread's own drag).
 */
export function Composer({
  busy,
  onSend,
  onQueue,
  onStop,
  placeholder = "Ask anything",
  focusKey,
  text: ownedText,
  onChangeText,
  error: ownerError,
  disabled = false,
  canSendEmpty = false,
  sendsWhileUploading,
  accent,
}: {
  busy: boolean;
  onSend: Deliver;
  onQueue?: Deliver;
  onStop?: () => void;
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
  /** Send does not wait for the attached images to upload: the owner gets those still uploading with their uploads. */
  sendsWhileUploading?: boolean;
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
  const uploads = useRef(new Map<string, Promise<string>>());
  const uploaded = images.filter((i): i is Attachment & SentImage => !!i.id).map(({ id, name }) => ({ id, name }));
  const { going, waiting } = sendable(images, uploads.current, !!sendsWhileUploading);
  const ready = (text.trim().length > 0 || going.length > 0 || canSendEmpty) && !waiting && !sending && !disabled;
  // The fallback field's height: React Native for web keeps a textarea's height, so it follows the draft's lines (one, up to INPUT_MAX).
  const fieldHeight = Math.min(INPUT_MAX, Math.max(44, text.split("\n").length * 22 + 2 * (INPUT_PAD + 2)));

  async function pick() {
    if (!target) return;
    const picked = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], allowsMultipleSelection: true, selectionLimit: 6, quality: 0.85 });
    if (picked.canceled) return;
    const added = picked.assets.map((a, n) => ({ key: `${Date.now()}-${n}`, uri: a.uri, name: a.fileName ?? "Image", mime: a.mimeType ?? "image/jpeg" }));
    setImages((xs) => [...xs, ...added]);
    for (const a of added) {
      uploads.current.set(a.key, uploadImage(target.baseUrl, token, a.uri, a.mime));
      follow(a.key);
    }
  }

  /** Marks the image done or failed when its upload settles, if it is still attached then. */
  function follow(key: string) {
    uploads.current.get(key)?.then(
      (id) => setImages((xs) => xs.map((x) => (x.key === key ? { ...x, id } : x))),
      (e) => {
        setLocalError(errorText(e));
        setImages((xs) => xs.map((x) => (x.key === key ? { ...x, failed: true } : x)));
      },
    );
  }

  async function deliver(how: Deliver) {
    const sentText = text;
    const sentImages = images;
    const parts = { text: sentText, images: going };
    setSending(true);
    setLocalError(undefined);
    setText("");
    setImages([]);
    // Put the images back without dropping any attached while it was sending; the text too, unless its owner does.
    const restore = () => {
      setImages((now) => [...sentImages, ...now]);
      // Those still uploading when it went are marked when they finish.
      for (const x of sentImages) if (!x.id && !x.failed) follow(x.key);
      if (!owned) setLocalText((now) => (now.trim() ? `${sentText}\n${now}` : sentText));
    };
    try {
      if ((await how(withImages(sentText, uploaded), parts)) === false) restore();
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
  const sendProps = {
    accent,
    disabled: sendDisabled,
    sending,
    stopping: !!stop,
    onPress: () => (stop ? stop() : void deliver(onSend)),
    onLongPress: busy && onQueue ? queueMenu : undefined,
  };
  return (
    <View style={s.root}>
      {shownError && <Text style={[s.error, { color: c.danger }]}>{shownError}</Text>}
      <Attachments images={images} onRemove={(key) => setImages((xs) => xs.filter((x) => x.key !== key))} />
      <View style={s.row}>
        <GlassMenu symbol="plus" icon={Plus} label="Add">
          <Button label="Photos" systemImage="photo.on.rectangle" onPress={() => void pick()} />
        </GlassMenu>
        {Platform.OS === "ios" ? (
          <View style={s.native}>
            <NativeField text={text} setText={setText} placeholder={placeholder} focusKey={focusKey} send={sendProps} />
          </View>
        ) : (
          <GlassSurface style={s.composer}>
            <View style={s.line}>
              <TextInput
                ref={input}
                value={text}
                onChangeText={setText}
                placeholder={placeholder}
                placeholderTextColor={c.muted}
                accessibilityLabel="Message"
                multiline
                style={[s.input, s.webInput, { color: c.text }, Platform.OS === "web" && { height: fieldHeight }]}
              />
              <SendButton {...sendProps} />
            </View>
          </GlassSurface>
        )}
      </View>
    </View>
  );
}

type SendProps = { accent?: string; disabled: boolean; sending: boolean; stopping: boolean; onPress: () => void; onLongPress?: () => void };

/**
 * The iOS field: SwiftUI's own TextField, one line that grows as you type (up to six, then it scrolls), in a Liquid Glass pill on
 * iOS 26 (the regular material before it), with SwiftUI's Send beside the text. The draft is the owner's: typing goes out through
 * `setText`, and what the owner writes in (a sent message cleared, a refused one put back) goes in through the field's ref.
 */
function NativeField({ text, setText, placeholder, focusKey, send }: { text: string; setText: (t: string) => void; placeholder: string; focusKey?: unknown; send: SendProps }) {
  const c = useColors();
  const state = useNativeState(text);
  const field = useRef<TextFieldRef>(null);
  const typed = useRef(text);
  useEffect(() => {
    if (text === typed.current) return;
    typed.current = text;
    void field.current?.setText(text);
  }, [text]);
  useEffect(() => {
    if (focusKey !== undefined) void field.current?.focus();
  }, [focusKey]);
  const pill = LIQUID
    ? glassEffect({ glass: { variant: "regular", interactive: true }, shape: "roundedRectangle", cornerRadius: 22 })
    : background({ type: "material", material: "regular" }, shapes.roundedRectangle({ cornerRadius: 22 }));
  return (
    <Host matchContents={{ vertical: true }} style={s.host}>
      <HStack alignment="bottom" spacing={6} modifiers={[padding({ leading: 16, trailing: 5, vertical: 5 }), pill]}>
        <TextField
          ref={field}
          axis="vertical"
          text={state}
          placeholder={placeholder}
          onTextChange={(t) => {
            typed.current = t;
            setText(t);
          }}
          modifiers={[lineLimit({ min: 1, max: 6 }), padding({ vertical: 7 }), accessibilityLabel("Message")]}
        />
        <Button
          label={send.stopping ? "Stop" : "Send"}
          systemImage={send.stopping ? "stop.fill" : "arrow.up"}
          onPress={send.onPress}
          modifiers={[
            labelStyle("iconOnly"),
            buttonStyle(LIQUID ? "glassProminent" : "borderedProminent"),
            buttonBorderShape("circle"),
            tint(send.accent ?? c.text),
            disabledModifier(send.disabled || send.sending),
            ...(send.onLongPress ? [onLongPressGesture(send.onLongPress)] : []),
          ]}
        />
      </HStack>
    </Host>
  );
}

/**
 * What a send takes: the uploaded images, and with `whileUploading` those on their way too (never the ones that failed); `waiting`
 * while Send has to wait for uploads.
 */
function sendable(images: Attachment[], uploads: Map<string, Promise<string>>, whileUploading: boolean) {
  const going: ComposerParts["images"] = [];
  for (const { key, uri, name, mime, id, failed } of images) {
    const upload = uploads.get(key);
    if (id) going.push({ id, name });
    else if (whileUploading && !failed && upload) going.push({ key, uri, name, mime, upload });
  }
  return { going, waiting: !whileUploading && images.some((i) => !i.id && !i.failed) };
}

/**
 * The attached images, in a row right above the field and lined up with it, as Messages and Photos show a pick: same-size rounded
 * thumbnails cropped to fill, each with a small remove badge sitting on its top-right corner, mostly off the picture. A spinner covers
 * one while it uploads; a failed one is outlined red with an alert mark. More than fit scroll sideways. Nothing is drawn behind the row: the thread's soft scroll edge is under it.
 */
function Attachments({ images, onRemove }: { images: Attachment[]; onRemove: (key: string) => void }) {
  const c = useColors();
  if (!images.length) return null;
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={s.tray} contentContainerStyle={s.images}>
      {images.map((i) => (
        <View key={i.key} style={s.item}>
          <View style={[s.thumb, { borderColor: i.failed ? c.danger : c.border }, i.failed && s.failed]}>
            <Image source={{ uri: i.uri }} contentFit="cover" style={StyleSheet.absoluteFill} accessibilityIgnoresInvertColors />
            {!i.id && !i.failed && (
              <View style={[StyleSheet.absoluteFill, s.veil]}>
                <ActivityIndicator color="#fff" />
              </View>
            )}
            {i.failed && (
              <View style={[StyleSheet.absoluteFill, s.veil]}>
                <Glyph symbol="exclamationmark.triangle.fill" icon={TriangleAlert} size={18} color="#fff" />
              </View>
            )}
          </View>
          <Pressable
            onPress={() => onRemove(i.key)}
            accessibilityRole="button"
            accessibilityLabel={`Remove ${i.name}`}
            hitSlop={10}
            style={[s.remove, { backgroundColor: c.text, borderColor: c.thread }]}
          >
            <Glyph symbol="xmark" icon={X} size={9} color={c.thread} weight="semibold" />
          </Pressable>
        </View>
      ))}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  root: { paddingHorizontal: 12, gap: 8 },
  // v0's and Grok's composer: a round + on its own, then one line in a glass pill the height of the + (it grows with the text), Send
  // inside it. No model picker: the dork chooses its model, or is told in the chat. On iOS the field is SwiftUI's (NativeField); this
  // React Native one is the fallback elsewhere.
  row: { flexDirection: "row", alignItems: "flex-end", gap: 8 },
  composer: { flex: 1, minWidth: 0, borderRadius: 22, paddingLeft: 4, paddingRight: 4 },
  line: { flexDirection: "row", alignItems: "flex-end", minHeight: 44 },
  input: { flex: 1, fontSize: size.message, lineHeight: 22, minHeight: 44, maxHeight: INPUT_MAX, paddingHorizontal: 10, paddingVertical: INPUT_PAD + 2, textAlign: "left" },
  // The row runs edge to edge, so thumbnails scroll off the screen's sides, and rests with the first one where the field starts (past
  // the + and its gap).
  tray: { marginHorizontal: -12, flexGrow: 0 },
  // Room above and between the thumbnails for the remove badges, which hang off their corners.
  images: { gap: 12, paddingLeft: 12 + GLASS_CIRCLE + 8, paddingRight: 12 + BADGE_OUT, paddingTop: BADGE_OUT },
  item: { width: THUMB, height: THUMB },
  thumb: { flex: 1, borderRadius: 14, borderCurve: "continuous", overflow: "hidden", borderWidth: StyleSheet.hairlineWidth },
  failed: { borderWidth: 2 },
  veil: { alignItems: "center", justifyContent: "center", backgroundColor: "rgba(0,0,0,0.35)" },
  // Messages' badge: a small solid circle on the corner, ringed in the page's colour so it reads apart from the picture.
  remove: { position: "absolute", top: -BADGE_OUT, right: -BADGE_OUT, width: 22, height: 22, borderRadius: 11, borderWidth: 2, alignItems: "center", justifyContent: "center" },
  error: { fontSize: size.small, paddingHorizontal: 8 },
  native: { flex: 1, minWidth: 0, gap: 6 },
  webInput: { outlineStyle: "none" } as object,
  host: { width: "100%" },
});

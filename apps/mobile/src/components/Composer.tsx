import * as Haptics from "expo-haptics";
import { Image } from "expo-image";
import { Button, Host, Image as SwiftImage, TextField, VStack, useNativeState, type TextFieldRef } from "@expo/ui/swift-ui";
import {
  accessibilityLabel,
  autocorrectionDisabled,
  background,
  buttonStyle,
  contentShape,
  disabled as disabledModifier,
  font,
  frame,
  lineLimit,
  onLongPressGesture,
  padding,
  shapes,
  textInputAutocapitalization,
} from "@expo/ui/swift-ui/modifiers";
import { Plus, TriangleAlert, X } from "@/components/icons";
import { useEffect, useRef, useState, type ComponentRef } from "react";
import { ActionSheetIOS, ActivityIndicator, Keyboard, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { KeyboardController } from "react-native-keyboard-controller";
import Animated, { Extrapolation, FadeIn, FadeOut, LinearTransition, interpolate, useAnimatedStyle, useSharedValue, withTiming, type SharedValue } from "react-native-reanimated";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { COMPOSER_COLLAPSE_SHIFT, IOS_KEYBOARD_EASING, useComposerExpand, useKeyboardOpen } from "@/components/ChatPage";
import { DictationWaveform } from "@/components/DictationWaveform";
import { GlassSurface, Glyph } from "@/components/Glass";
import { GlassMenu } from "@/components/GlassMenu";
import { PressableScale } from "@/components/HeaderChrome";
import { SendButton } from "@/components/SendButton";
import { useMobileDictation, type DictationPhase } from "@/lib/dictation";
import { errorText } from "@/lib/format";
import { uploadImage } from "@/lib/images";
import { getDraft, putBack, saveDraft, updateDraft, useDraft, type DraftImage as Attachment } from "@/lib/drafts";
import { closePhotoSheet, isPhotoSheetOpen, openPhotoSheet, takePhoto as shoot } from "@/lib/photos";
import { useWorkspace } from "@/lib/workspaces";
import { type as size, useColors, useIsDark } from "@/lib/theme";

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
/** Each attached image's upload, by its key, kept across screens: one that ends after its chat closed still marks that chat's draft. */
const uploads = new Map<string, Promise<string>>();
/** The most photos one pick attaches. */
const PICK_LIMIT = 6;
/** An attached image's thumbnail, square. */
const THUMB = 64;
/** How far an attachment's remove badge hangs past the thumbnail's top and right edges. */
const BADGE_OUT = 7;
const BRAND_GREEN = "#1BC859";
const FOOTER_HEIGHT = 48;
/** The iOS field's round controls (+ and Send), as in Messages: a 36pt circle in a 44pt tap slot, so each sits 4pt from the pill's edge. */
const KNOB = 36;
const SLOT = 44;
/** One-row pill: the text sits 1pt low and the controls 3pt high of its centre (field padding 14/10, footer inset 4), so each moves to meet it. */
const COLLAPSED_TEXT_NUDGE = 1;
const COLLAPSED_CONTROLS_NUDGE = 3;

/** The message with its images, the way the desktop writes it: `![name](dorks-image:<id>)` after the text. */
const withImages = (text: string, images: SentImage[]) => [text.trim(), ...images.map((i) => `![${i.name.replace(/[[\]\n]/g, " ")}](dorks-image:${i.id})`)].filter(Boolean).join("\n\n");

/**
 * The message box of home and of a chat. While a turn runs, a tap sends now (steering it) and a long press offers to queue it. A drag
 * in the field scrolls its text; the keyboard goes when the thread is dragged down (ChatPage, the thread's own drag).
 */
export function Composer({
  draftKey,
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
  modelChip,
}: {
  /** Names the draft (lib/drafts): its text and images stay when the box closes, another chat opens or the app restarts. */
  draftKey: string;
  busy: boolean;
  onSend: Deliver;
  onQueue?: Deliver;
  onStop?: () => void;
  placeholder?: string;
  /** Focuses the field whenever it changes (after the first render). */
  focusKey?: unknown;
  /** The draft's text, when its owner follows its edits (a chat's thread keeps a copy and writes into it). The owner puts back a refused one. */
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
  /** Optional model/agent chooser pill rendered beside + inside the composer in the same solid pill style. */
  modelChip?: { provider?: string; label: string; detail?: string; onPress: () => void };
}) {
  const c = useColors();
  const { target, token, user } = useWorkspace();
  const { owned, text, images, setText, setImages } = useComposerDraft(user.id, draftKey, ownedText, onChangeText);
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  useEffect(() => {
    if (focusKey !== undefined) input.current?.focus();
  }, [focusKey]);
  const [sending, setSending] = useState(false);
  const [localError, setLocalError] = useState<string>();

  // Images of a restored draft that had not finished uploading, or failed to, upload again.
  const baseUrl = target?.baseUrl;
  useEffect(() => {
    if (!baseUrl) return;
    for (const i of getDraft(user.id, draftKey).images) if (!i.id && i.uri && !uploads.has(i.key)) upload(i.key, i.uri, i.mime);
  }, [user.id, draftKey, baseUrl]);
  const uploaded = images.filter((i): i is Attachment & SentImage => !!i.id).map(({ id, name }) => ({ id, name }));
  const { going, waiting } = sendable(images, !!sendsWhileUploading);
  const ready = (text.trim().length > 0 || going.length > 0 || canSendEmpty) && !waiting && !sending && !disabled;
  // The fallback field's height: React Native for web keeps a textarea's height, so it follows the draft's lines (one, up to INPUT_MAX).
  const fieldHeight = Math.min(INPUT_MAX, Math.max(44, text.split("\n").length * 22 + 2 * (INPUT_PAD + 2)));

  /** Starts an attached image's upload and follows it. */
  function upload(key: string, uri: string, mime: string) {
    if (!target) return;
    uploads.set(key, uploadImage(target.baseUrl, token, uri, mime));
    if (getDraft(user.id, draftKey).images.some((x) => x.key === key && x.failed)) setImages((xs) => xs.map((x) => (x.key === key ? { ...x, failed: false } : x)));
    follow(key);
  }

  /**
   * Photos: the system picker in a half sheet, as in Messages, with no photo-library permission. A photo joins the row the moment it is
   * ticked, starts uploading once its file is ready (HEIC and Live Photos as JPEG), and leaves when it is unticked.
   */
  async function pickPhotos() {
    if (!target) return;
    if (isPhotoSheetOpen()) {
      closePhotoSheet();
      return;
    }
    // The attachment key of each photo ticked now, by its library id.
    const keys = new Map<string, string>();
    const fail = (key: string) => setImages((xs) => xs.map((x) => (x.key === key ? { ...x, failed: true } : x)));
    try {
      await openPhotoSheet({
        limit: PICK_LIMIT,
        selected: images.flatMap((i) => (i.asset && !i.failed ? [i.asset] : [])),
        camera: () => void takePhoto(),
        pick: (asset, name) => {
          const key = `${Date.now()}-${asset}`;
          keys.set(asset, key);
          setImages((xs) => [...xs.filter((x) => x.asset !== asset), { key, asset, name, mime: "image/jpeg" }]);
        },
        remove: (asset) => {
          keys.delete(asset);
          setImages((xs) => xs.filter((x) => x.asset !== asset));
        },
        load: (photo) => {
          const key = keys.get(photo.id);
          if (!key || !getDraft(user.id, draftKey).images.some((x) => x.key === key)) return;
          if ("error" in photo) {
            setLocalError(photo.error);
            return fail(key);
          }
          setImages((xs) => xs.map((x) => (x.key === key ? { ...x, uri: photo.uri, mime: photo.mime, name: photo.name } : x)));
          upload(key, photo.uri, photo.mime);
        },
      });
    } catch (e) {
      setLocalError(errorText(e));
    }
  }

  /** Camera: the system camera (the one permission the composer asks for); the shot is attached as JPEG. */
  async function takePhoto() {
    if (!target) return;
    try {
      const photo = await shoot();
      if (!photo) return;
      const key = `${Date.now()}-camera`;
      setImages((xs) => [...xs, { key, uri: photo.uri, name: photo.name, mime: photo.mime }]);
      upload(key, photo.uri, photo.mime);
    } catch (e) {
      setLocalError(errorText(e));
    }
  }

  function detach(key: string) {
    setImages((xs) => xs.filter((x) => x.key !== key));
  }

  /** Marks the image done or failed when its upload settles, if it is still attached then. */
  function follow(key: string) {
    uploads.get(key)?.then(
      (id) => setImages((xs) => xs.map((x) => (x.key === key ? { ...x, id } : x))),
      (e) => {
        uploads.delete(key);
        setLocalError(errorText(e));
        setImages((xs) => xs.map((x) => (x.key === key ? { ...x, failed: true } : x)));
      },
    );
  }

  async function deliver(how: Deliver) {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    closePhotoSheet();
    Keyboard.dismiss();
    void KeyboardController.dismiss();
    const sentText = text;
    const sentImages = images;
    const parts = { text: sentText, images: going };
    setSending(true);
    setLocalError(undefined);
    if (owned) {
      setText("");
      setImages(() => []);
    } else updateDraft(user.id, draftKey, () => ({ text: "", images: [] }), true);
    // Put the images back without dropping any attached while it was sending; the text too, unless its owner does.
    const restore = () => {
      setImages((now) => [...sentImages, ...now]);
      // Those still uploading when it went are marked when they finish; one that failed meanwhile uploads again.
      for (const x of sentImages) {
        if (x.id || x.failed) continue;
        if (uploads.has(x.key)) follow(x.key);
        else if (x.uri) upload(x.key, x.uri, x.mime);
      }
      if (!owned) updateDraft(user.id, draftKey, (now) => ({ text: putBack(sentText, now.text) }));
    };
    try {
      if ((await how(withImages(sentText, uploaded), parts)) === false) restore();
    } catch (e) {
      restore();
      setLocalError(errorText(e));
    } finally {
      if (!owned) saveDraft(user.id, draftKey);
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
    <View pointerEvents="box-none" style={s.root}>
      {shownError && <Text style={[s.error, { color: c.danger }]}>{shownError}</Text>}
      <View pointerEvents="box-none" style={s.row}>
        {Platform.OS === "ios" ? (
          <NativeField
            // A box of its own per draft: a late edit or dictated word never lands in the chat opened next.
            key={draftKey}
            text={text}
            setText={setText}
            placeholder={placeholder}
            focusKey={focusKey}
            attachments={<Attachments images={images} onRemove={detach} />}
            hasAttachments={images.length > 0}
            send={sendProps}
            add={{ camera: () => void takePhoto(), photos: () => void pickPhotos() }}
            modelChip={modelChip}
          />
        ) : (
          <>
            <GlassMenu symbol="plus" icon={Plus} label="Add">
              <Button label="Camera" systemImage="camera" onPress={() => void takePhoto()} />
              <Button label="Photos" systemImage="photo.on.rectangle" onPress={() => void pickPhotos()} />
            </GlassMenu>
            <GlassSurface style={s.composer}>
              <Attachments images={images} onRemove={detach} />
              <View style={s.line}>
                <TextInput
                  ref={input}
                  value={text}
                  onChangeText={setText}
                  placeholder={placeholder}
                  placeholderTextColor={c.muted}
                  accessibilityLabel="Message"
                  autoCorrect
                  spellCheck
                  autoCapitalize="sentences"
                  multiline
                  style={[s.input, s.webInput, { color: c.text }, Platform.OS === "web" && { height: fieldHeight }]}
                />
                <SendButton {...sendProps} />
              </View>
            </GlassSurface>
          </>
        )}
      </View>
    </View>
  );
}

/** The box's draft: its images always from lib/drafts, its text too unless the owner passes it. */
function useComposerDraft(userId: string, draftKey: string, ownedText?: string, onChangeText?: (text: string) => void) {
  const draft = useDraft(userId, draftKey);
  const owned = ownedText !== undefined;
  return {
    owned,
    text: owned ? ownedText : draft.text,
    images: draft.images,
    setText: (next: string) => (onChangeText ? onChangeText(next) : updateDraft(userId, draftKey, () => ({ text: next }))),
    setImages: (next: (now: Attachment[]) => Attachment[]) => updateDraft(userId, draftKey, (now) => ({ images: next(now.images) })),
  };
}

type SendProps = { accent?: string; disabled: boolean; sending: boolean; stopping: boolean; onPress: () => void; onLongPress?: () => void };

function sendButtonElement(send: SendProps, c: ReturnType<typeof useColors>) {
  const off = send.disabled || send.sending;
  const fill = off ? c.selected : send.stopping ? c.text : (send.accent ?? BRAND_GREEN);
  const ink = off ? c.muted : send.stopping ? c.surface : "#ffffff";
  return (
    <Button
      onPress={send.onPress}
      modifiers={[buttonStyle("plain"), disabledModifier(off), accessibilityLabel(send.stopping ? "Stop" : "Send"), ...(send.onLongPress ? [onLongPressGesture(send.onLongPress)] : [])]}
    >
      <SwiftImage systemName={send.stopping ? "stop.fill" : "arrow.up"} color={ink} modifiers={knob(fill, send.stopping ? 13 : 16)} />
    </Button>
  );
}

function addButtonElement(color: string, onPress: () => void) {
  return (
    <Button onPress={onPress} modifiers={[buttonStyle("plain"), accessibilityLabel("Attach photo or camera")]}>
      <SwiftImage systemName="plus" color={color} modifiers={bareKnob(18)} />
    </Button>
  );
}

const WAVEFORM_ENTERING = FadeIn.duration(180);

/**
 * The iOS field, driven strictly on the UI thread with zero Yoga height thrashing and zero duplicate controls:
 * - `+`, `mic`, and `Send` live once in the bottom bar and never unmount or duplicate during keyboard transitions.
 * - `TextField` keeps one constant SwiftUI tree and padding, gliding smoothly between the collapsed single-line pill and the
 *   expanded top row via GPU `translateX`/`translateY`.
 * - The white/charcoal rounded pill background is an isolated childless absolute layer animating `top`, keeping `borderRadius: 24`
 *   crisp without triggering sibling reflows.
 */
function NativeField({
  text,
  setText,
  placeholder,
  focusKey,
  attachments,
  hasAttachments,
  send,
  add,
  modelChip,
}: {
  text: string;
  setText: (t: string) => void;
  placeholder: string;
  focusKey?: unknown;
  attachments?: React.ReactNode;
  hasAttachments?: boolean;
  send: SendProps;
  add: { camera: () => void; photos: () => void };
  modelChip?: { provider?: string; label: string; detail?: string; onPress: () => void };
}) {
  const c = useColors();
  const dark = useIsDark();
  const keyboardOpen = useKeyboardOpen();
  const dictation = useMobileDictation({ text, onChangeText: setText });
  const dictating = dictation.phase !== "idle";
  // Dictating opens the box as a draft does: the words go in the field, the waveform in the row under it.
  const pinnedOpen = text.trim().length > 0 || !!hasAttachments || dictating;
  const expanded = keyboardOpen || pinnedOpen;

  const composerExpand = useComposerExpand();
  const fallbackSV = useSharedValue(pinnedOpen ? 1 : 0);
  const setPinnedOpen = composerExpand?.setPinnedOpen;
  useEffect(() => {
    if (setPinnedOpen) setPinnedOpen(pinnedOpen);
    else fallbackSV.set(withTiming(pinnedOpen ? 1 : 0, { duration: 250, easing: IOS_KEYBOARD_EASING }));
  }, [pinnedOpen, setPinnedOpen, fallbackSV]);
  useEffect(() => {
    return () => {
      setPinnedOpen?.(false);
    };
  }, [setPinnedOpen]);

  const progress: SharedValue<number> = composerExpand?.progress ?? fallbackSV;

  const pillSurfaceStyle = useAnimatedStyle(() => ({
    top: interpolate(progress.get(), [0, 1], [COMPOSER_COLLAPSE_SHIFT, 0], Extrapolation.CLAMP),
  }));

  const fieldTransformStyle = useAnimatedStyle(() => {
    const p = progress.get();
    return {
      transform: [
        { translateX: interpolate(p, [0, 1], [32, 0], Extrapolation.CLAMP) },
        { translateY: interpolate(p, [0, 1], [COMPOSER_COLLAPSE_SHIFT - COLLAPSED_TEXT_NUDGE, 0], Extrapolation.CLAMP) },
      ],
    };
  });

  // Collapsed, the pill is one row tall: the + / mic / Send row and the text must share its centre line.
  const footerStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: interpolate(progress.get(), [0, 1], [COLLAPSED_CONTROLS_NUDGE, 0], Extrapolation.CLAMP) }],
  }));

  const topFadeStyle = useAnimatedStyle(() => ({
    opacity: interpolate(progress.get(), [0.65, 1], [0, 1], Extrapolation.CLAMP),
  }));

  const modelChipStyle = useAnimatedStyle(() => {
    const p = progress.get();
    return {
      opacity: interpolate(p, [0.35, 1], [0, 1], Extrapolation.CLAMP),
      transform: [{ translateX: interpolate(p, [0, 1], [-8, 0], Extrapolation.CLAMP) }],
    };
  });

  const collapsedMaskStyle = useAnimatedStyle(() => ({
    opacity: interpolate(progress.get(), [0, 0.55], [1, 0], Extrapolation.CLAMP),
  }));

  const state = useNativeState(text);
  const field = useRef<TextFieldRef>(null);
  const typed = useRef(text);
  const { cancel, wrote } = dictation;
  useEffect(() => {
    if (text === typed.current) return;
    typed.current = text;
    // The owner put other text in (a sent message cleared, another draft): the recording must not write into that.
    if (!wrote(text)) cancel();
    void field.current?.setText(text);
  }, [text, cancel, wrote]);
  useEffect(() => {
    if (focusKey !== undefined) void field.current?.focus();
  }, [focusKey]);
  const addButton = addButtonElement(c.text, add.photos);
  const sendButton = sendButtonElement(
    {
      ...send,
      onPress: () => {
        if (!send.stopping) cancel();
        send.onPress();
      },
    },
    c,
  );
  const fill = dark ? "#1c1c1e" : "#ffffff";
  const borderColor = dark ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.06)";
  return (
    <View pointerEvents="box-none" style={s.nativeCardWrap}>
      <View pointerEvents="box-none" style={s.nativeStack}>
        <Animated.View pointerEvents="none" style={[s.pillSurface, { backgroundColor: fill, borderColor }, pillSurfaceStyle]} />
        {attachments}
        <Animated.View pointerEvents="box-none" style={[s.fieldWrap, fieldTransformStyle]}>
          <Host matchContents={{ vertical: true }} style={s.host}>
            <VStack spacing={0}>
              <TextField
                ref={field}
                axis="vertical"
                text={state}
                placeholder={placeholder}
                onTextChange={(t) => {
                  if (!dictation.typed(t)) return;
                  typed.current = t;
                  setText(t);
                }}
                modifiers={[
                  lineLimit({ min: 1, max: 6 }),
                  padding({ top: 14, bottom: 10, horizontal: 16 }),
                  autocorrectionDisabled(false),
                  textInputAutocapitalization("sentences"),
                  accessibilityLabel("Message"),
                ]}
              />
            </VStack>
          </Host>
          <Animated.View pointerEvents="none" style={[s.topFadeClip, topFadeStyle]}>
            <View style={s.topFade}>
              <ComposerTopFade />
            </View>
          </Animated.View>
        </Animated.View>
        <Animated.View pointerEvents="box-none" style={[s.footer, footerStyle]}>
          <Host matchContents>{addButton}</Host>
          {dictating ? (
            <Animated.View key="waveform" entering={WAVEFORM_ENTERING} style={s.waveform}>
              <DictationWaveform levels={dictation.levels} />
            </Animated.View>
          ) : (
            <>
              {modelChip && (
                <Animated.View pointerEvents={expanded ? "auto" : "none"} accessibilityElementsHidden={!expanded} style={[s.chipWrap, modelChipStyle]}>
                  <ModelChipButton chip={modelChip} />
                </Animated.View>
              )}
              <View pointerEvents="none" style={s.footerSpacer} />
            </>
          )}
          <View style={s.rightControls}>
            <Animated.View pointerEvents="none" style={[s.rightControlsMask, collapsedMaskStyle]}>
              <CollapsedRightMask color={fill} />
            </Animated.View>
            <MicButton phase={dictation.phase} onPress={dictation.toggle} />
            <Host matchContents>{sendButton}</Host>
          </View>
        </Animated.View>
      </View>
    </View>
  );
}

function CollapsedRightMask({ color }: { color: string }) {
  return (
    <View style={[StyleSheet.absoluteFill, s.rightMaskRow]}>
      <View style={s.rightMaskFade}>
        <Svg width="100%" height="100%" preserveAspectRatio="none" viewBox="0 0 100 100">
          <Defs>
            <LinearGradient id="composer-right-fade" x1="0" y1="0" x2="1" y2="0">
              <Stop offset="0" stopColor={color} stopOpacity={0} />
              <Stop offset="1" stopColor={color} stopOpacity={1} />
            </LinearGradient>
          </Defs>
          <Rect x={0} y={0} width={100} height={100} fill="url(#composer-right-fade)" />
        </Svg>
      </View>
      <View style={[s.rightMaskSolid, { backgroundColor: color }]} />
    </View>
  );
}

function ComposerTopFade() {
  const dark = useIsDark();
  const edge = dark ? "#1c1c1e" : "#ffffff";
  return (
    <Svg width="100%" height="100%" preserveAspectRatio="none" viewBox="0 0 100 100">
      <Defs>
        <LinearGradient id="composer-top-fade" x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor={edge} stopOpacity={0.94} />
          <Stop offset="0.45" stopColor={edge} stopOpacity={0.55} />
          <Stop offset="1" stopColor={edge} stopOpacity={0} />
        </LinearGradient>
      </Defs>
      <Rect x={0} y={0} width={100} height={100} fill="url(#composer-top-fade)" />
    </Svg>
  );
}

function ModelChipButton({ chip }: { chip: { label: string; detail?: string; onPress: () => void } }) {
  const c = useColors();
  return (
    <PressableScale onPress={chip.onPress} accessibilityLabel={`Model ${chip.label}${chip.detail ? ` ${chip.detail}` : ""}`} style={s.chipSlot}>
      <View style={s.chipPill}>
        <Text numberOfLines={1} style={[s.chipLabel, { color: c.text }]}>
          {chip.label}
        </Text>
        {chip.detail ? (
          <Text numberOfLines={1} style={[s.chipDetail, { color: c.muted }]}>
            {chip.detail}
          </Text>
        ) : null}
      </View>
    </PressableScale>
  );
}

function MicButton({ phase, onPress }: { phase: DictationPhase; onPress: () => void }) {
  const c = useColors();
  const listening = phase === "listening";
  if (phase === "connecting" || phase === "finishing") {
    return (
      <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={phase === "finishing" ? "Finishing dictation" : "Connecting dictation"} style={s.micConnecting}>
        <ActivityIndicator size="small" color={c.muted} />
      </Pressable>
    );
  }
  return (
    <Host matchContents>
      <Button onPress={onPress} modifiers={[buttonStyle("plain"), accessibilityLabel(listening ? "Stop dictation" : "Dictate")]}>
        <SwiftImage systemName={listening ? "stop.fill" : "mic.fill"} color={listening ? "#ffffff" : c.muted} modifiers={listening ? knob(c.danger, 12) : bareKnob(17)} />
      </Button>
    </Host>
  );
}

/** A bare glyph centred in its 44pt tap slot with no background fill. */
function bareKnob(glyph: number) {
  return [font({ size: glyph, weight: "regular" }), frame({ width: SLOT, height: SLOT }), contentShape(shapes.rectangle())];
}

/** A control's glyph in its 36pt circle, centred in the 44pt slot that takes the tap. */
function knob(fill: string, glyph: number) {
  return [font({ size: glyph, weight: "semibold" }), frame({ width: KNOB, height: KNOB }), background(fill, shapes.circle()), frame({ width: SLOT, height: SLOT }), contentShape(shapes.rectangle())];
}

/**
 * What a send takes: the uploaded images, and with `whileUploading` those on their way too (never the ones that failed); `waiting`
 * while Send has to wait for uploads, or for a ticked photo's file.
 */
function sendable(images: Attachment[], whileUploading: boolean) {
  const going: ComposerParts["images"] = [];
  for (const { key, uri, name, mime, id, failed } of images) {
    const upload = uploads.get(key);
    if (id) going.push({ id, name });
    else if (whileUploading && !failed && upload && uri) going.push({ key, uri, name, mime, upload });
  }
  return { going, waiting: images.some((i) => !i.id && !i.failed && (!whileUploading || !i.uri)) };
}

/**
 * The attached images, in a row right above the field and lined up with it, as Messages and Photos show a pick: same-size rounded
 * thumbnails cropped to fill, each with a small remove badge sitting on its top-right corner, mostly off the picture. A spinner covers
 * one while it uploads; a failed one is outlined red with an alert mark. More than fit scroll sideways. Nothing is drawn behind the row: the thread's soft scroll edge is under it.
 */
const ATTACHMENTS_HEIGHT = THUMB + 14;
const THUMB_ENTERING = FadeIn.duration(160);
const THUMB_EXITING = FadeOut.duration(120);
const THUMB_LAYOUT = LinearTransition.duration(200);

function Attachments({ images, onRemove }: { images: Attachment[]; onRemove: (key: string) => void }) {
  const c = useColors();
  const hasImages = images.length > 0;
  const openSV = useSharedValue(hasImages ? 1 : 0);
  useEffect(() => {
    openSV.set(withTiming(hasImages ? 1 : 0, { duration: 220, easing: IOS_KEYBOARD_EASING }));
  }, [hasImages, openSV]);
  const trayStyle = useAnimatedStyle(() => {
    const p = openSV.get();
    return {
      height: interpolate(p, [0, 1], [0, ATTACHMENTS_HEIGHT], Extrapolation.CLAMP),
      opacity: interpolate(p, [0.1, 1], [0, 1], Extrapolation.CLAMP),
    };
  });
  return (
    <Animated.View pointerEvents={hasImages ? "auto" : "none"} style={[s.trayWrap, trayStyle]}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={s.tray} contentContainerStyle={s.images}>
        {images.map((i) => (
          <Animated.View key={i.key} entering={THUMB_ENTERING} exiting={THUMB_EXITING} layout={THUMB_LAYOUT} style={s.item}>
            <View style={[s.thumb, { borderColor: i.failed ? c.danger : c.border }, i.failed && s.failed]}>
              {i.uri && <Image source={{ uri: i.uri }} contentFit="cover" style={StyleSheet.absoluteFill} accessibilityIgnoresInvertColors />}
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
          </Animated.View>
        ))}
      </ScrollView>
    </Animated.View>
  );
}

const s = StyleSheet.create({
  root: { paddingHorizontal: 12, gap: 8 },
  row: { flexDirection: "row", alignItems: "flex-end", gap: 8 },
  nativeCardWrap: { flex: 1, minWidth: 0 },
  pillSurface: { position: "absolute", left: 0, right: 0, bottom: 0, borderRadius: 24, borderCurve: "continuous", borderWidth: StyleSheet.hairlineWidth },
  composer: { flex: 1, minWidth: 0, borderRadius: 22, paddingLeft: 4, paddingRight: 4 },
  line: { flexDirection: "row", alignItems: "flex-end", minHeight: 44 },
  input: { flex: 1, fontSize: size.message, lineHeight: 22, minHeight: 44, maxHeight: INPUT_MAX, paddingHorizontal: 10, paddingVertical: INPUT_PAD + 2, textAlign: "left" },
  // Attachments sit inside the top of the composer card, matching desktop.
  trayWrap: { overflow: "hidden", borderTopLeftRadius: 24, borderTopRightRadius: 24, borderCurve: "continuous" },
  tray: { flexGrow: 0 },
  images: { gap: 10, paddingHorizontal: 12, paddingTop: 12, paddingBottom: 2 },
  item: { width: THUMB, height: THUMB },
  thumb: { flex: 1, borderRadius: 12, borderCurve: "continuous", overflow: "hidden", borderWidth: StyleSheet.hairlineWidth },
  failed: { borderWidth: 2 },
  veil: { alignItems: "center", justifyContent: "center", backgroundColor: "rgba(0,0,0,0.35)" },
  remove: { position: "absolute", top: -BADGE_OUT, right: -BADGE_OUT, width: 22, height: 22, borderRadius: 11, borderWidth: 2, alignItems: "center", justifyContent: "center" },
  error: { fontSize: size.small, paddingHorizontal: 8 },
  webInput: { outlineStyle: "none" } as object,
  nativeStack: { position: "relative", width: "100%" },
  fieldWrap: { position: "relative", width: "100%" },
  topFadeClip: {
    position: "absolute",
    top: StyleSheet.hairlineWidth,
    left: StyleSheet.hairlineWidth,
    right: StyleSheet.hairlineWidth,
    bottom: 0,
    borderTopLeftRadius: 24 - StyleSheet.hairlineWidth,
    borderTopRightRadius: 24 - StyleSheet.hairlineWidth,
    borderCurve: "continuous",
    overflow: "hidden",
  },
  topFade: { position: "absolute", top: 0, left: 0, right: 0, height: 14 },
  host: { width: "100%" },
  footer: { height: FOOTER_HEIGHT, flexDirection: "row", alignItems: "center", paddingHorizontal: 4, paddingBottom: 4 },
  footerSpacer: { flex: 1 },
  waveform: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", paddingHorizontal: 4 },
  rightControls: { position: "relative", flexDirection: "row", alignItems: "center" },
  rightControlsMask: { position: "absolute", top: 2, bottom: 2, left: -18, right: 4, borderTopRightRadius: 22, borderBottomRightRadius: 22, overflow: "hidden" },
  rightMaskRow: { flexDirection: "row" },
  rightMaskFade: { width: 22, height: "100%" },
  rightMaskSolid: { flex: 1, height: "100%" },
  micConnecting: { width: SLOT, height: SLOT, alignItems: "center", justifyContent: "center" },
  chipWrap: { flexShrink: 1 },
  chipSlot: { height: SLOT, paddingHorizontal: 2, justifyContent: "center", flexShrink: 1 },
  chipPill: { height: KNOB, borderRadius: KNOB / 2, paddingHorizontal: 6, flexDirection: "row", alignItems: "center", gap: 4 },
  chipLabel: { fontSize: 15.5, fontWeight: "500", flexShrink: 1 },
  chipDetail: { fontSize: 15.5, fontWeight: "500" },
});

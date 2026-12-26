import { Directory, File, Paths } from "expo-file-system";
import { Image, type ImageSource } from "expo-image";
import { SymbolView, type SFSymbol } from "expo-symbols";
import { toByteArray } from "base64-js";
import { useEffect, useState } from "react";
import { Modal, Platform, Pressable, Share, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { GestureDetector, GestureHandlerRootView, useExclusiveGestures, usePanGesture, usePinchGesture, useSimultaneousGestures, useTapGesture } from "react-native-gesture-handler";
import Animated, { cancelAnimation, Easing, interpolate, useAnimatedStyle, useSharedValue, withDecay, withSpring, withTiming, type SharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { NativeCircleButton } from "@/components/NativeControls";
import { radius, type as size, useColors, useIsDark } from "@/lib/theme";

/** One image in the viewer: where it loads from (with the workspace's credentials when it is the workspace's), an optional smaller copy shown until it does, and its pixel size when known. */
export type ViewerImage = { source: ImageSource & { uri: string }; placeholder?: ImageSource; alt: string; width?: number; height?: number };
export type Rect = { x: number; y: number; width: number; height: number };

const GAP = 20;
/** Space reserved beyond the safe area for the top controls (Close, counter, Share), bottom caption, and side breathing room so full-screen phone screenshots never collide with the viewer's chrome. */
const TOP_MARGIN = 68;
const BOTTOM_MARGIN = 68;
const SIDE_MARGIN = 16;
const MAX_SCALE = 5;
const DOUBLE_TAP_SCALE = 2.5;
/** How far a pull travels, or how fast, before letting go closes the viewer. */
const DISMISS_DISTANCE = 100;
const DISMISS_VELOCITY = 900;
const SPRING = { damping: 30, stiffness: 320, mass: 1 };
const PAGE_SPRING = { damping: 38, stiffness: 360, mass: 1, overshootClamping: true };
const MORPH = { duration: 340, easing: Easing.bezier(0.22, 1, 0.36, 1) };
const FADE = { duration: 220, easing: Easing.out(Easing.quad) };
/** The rounding shared by thread thumbnails and the framed image in the viewer. */
const FRAME_RADIUS = radius.control;

/**
 * The iPhone app's full-screen image viewer, over everything (the tab bar and status bar included). It grows out of the thumbnail
 * that was tapped, showing that thumbnail's pixels until the full image loads, and shrinks back into it on close. Swipe sideways
 * between images, pinch or double-tap to zoom (pan when zoomed, with momentum), pull down (or up) to close, tap to hide the controls.
 * Everything moves on the UI thread: gestures write shared values, and React only learns which image settled.
 */
export function ImageViewer({
  images,
  index: start,
  origin,
  preview,
  onShown,
  onClosed,
}: {
  images: ViewerImage[];
  index: number;
  /** The tapped thumbnail on screen, if it is visible: the viewer grows from it and closes into it. */
  origin?: Rect;
  /** The tapped thumbnail's pixels, shown in place of the full image until it loads. */
  preview?: ImageSource;
  /** The viewer covers the screen: the thumbnail under it can hide. */
  onShown: () => void;
  onClosed: () => void;
}) {
  const { width: W, height: H } = useWindowDimensions();
  const c = useColors();
  const dark = useIsDark();
  const insets = useSafeAreaInsets();
  const count = images.length;
  const step = W + GAP;
  const stage: Rect = {
    x: insets.left + SIDE_MARGIN,
    y: insets.top + TOP_MARGIN,
    width: Math.max(1, W - insets.left - insets.right - SIDE_MARGIN * 2),
    height: Math.max(1, H - insets.top - insets.bottom - TOP_MARGIN - BOTTOM_MARGIN),
  };
  const cx = stage.x + stage.width / 2;
  const cy = stage.y + stage.height / 2;
  const outlineColor = dark ? "rgba(255,255,255,0.1)" : "rgba(0,0,0,0.1)";
  const [index, setIndex] = useState(start);
  const [chrome, setChrome] = useState(true);
  const [sizes, setSizes] = useState<Record<number, { width: number; height: number; type?: string }>>(() =>
    Object.fromEntries(images.flatMap((image, i) => (image.width && image.height ? [[i, { width: image.width, height: image.height }]] : []))),
  );
  const fitOf = (i: number) => fit(sizes[i], stage);
  // The open (and close) morph needs the image's shape; without it, the viewer fades.
  const morphs = !!origin && !!sizes[start];

  const current = useSharedValue(start);
  const pager = useSharedValue(-start * step);
  const scale = useSharedValue(1);
  const tx = useSharedValue(0);
  const ty = useSharedValue(0);
  const dragX = useSharedValue(0);
  const dragY = useSharedValue(0);
  const shown = useSharedValue(0);
  const lift = useSharedValue(morphs ? 0 : 1);
  const controls = useSharedValue(1);
  const closing = useSharedValue(false);
  const pinching = useSharedValue(false);
  const mode = useSharedValue(0); // 0 none, 1 pan the zoomed image, 2 page, 3 pull to close
  const fitW = useSharedValue(fitOf(start).width);
  const fitH = useSharedValue(fitOf(start).height);
  const from = useSharedValue({ x: 0, y: 0, pager: 0, scale: 1, fx: 0, fy: 0 });

  const fitted = fitOf(index);
  useEffect(() => {
    fitW.value = fitted.width;
    fitH.value = fitted.height;
  }, [fitted.width, fitted.height, fitW, fitH]);

  // A rotation re-lays the pages out; keep the settled one in view.
  useEffect(() => {
    pager.value = -current.value * step;
  }, [step, pager, current]);

  useEffect(() => {
    shown.value = withTiming(1, morphs ? MORPH : FADE);
    if (morphs) lift.value = withTiming(1, MORPH);
    // The first frame is drawn over the thumbnail before the thumbnail hides, so nothing blinks.
    const frame = requestAnimationFrame(onShown);
    return () => cancelAnimationFrame(frame);
    // Runs once, as the viewer opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    controls.value = withTiming(chrome ? 1 : 0, FADE);
  }, [chrome, controls]);

  const toggleChrome = () => setChrome((on) => !on);
  const settle = (i: number) => setIndex(i);

  const close = () => {
    "worklet";
    if (closing.value) return;
    closing.value = true;
    cancelAnimation(tx);
    cancelAnimation(ty);
    cancelAnimation(scale);
    const done = (finished?: boolean) => {
      "worklet";
      if (finished) scheduleOnRN(onClosed);
    };
    if (morphs && current.value === start) {
      // Back into the thumbnail, from wherever the pull or the zoom left the image.
      for (const v of [tx, ty, dragX, dragY]) v.value = withTiming(0, MORPH);
      scale.value = withTiming(1, MORPH);
      lift.value = withTiming(0, MORPH);
      shown.value = withTiming(0, MORPH, done);
    } else {
      // No thumbnail to land in: carry on in the pull's direction and fade.
      dragY.value = withTiming(dragY.value + (dragY.value < 0 ? -1 : 1) * H * 0.15, FADE);
      shown.value = withTiming(0, FADE, done);
    }
  };

  const bounds = (s: number) => {
    "worklet";
    return {
      x: span((fitW.value * s) / 2, cx, W),
      y: span((fitH.value * s) / 2, cy, H),
    };
  };

  const pan = usePanGesture({
    maxPointers: 1,
    onActivate: (e) => {
      "worklet";
      if (closing.value || pinching.value) return;
      cancelAnimation(tx);
      cancelAnimation(ty);
      from.value = { ...from.value, x: tx.value, y: ty.value, pager: pager.value };
      if (scale.value > 1.01) mode.value = 1;
      else if (Math.abs(e.translationX) > Math.abs(e.translationY)) {
        cancelAnimation(pager);
        from.value = { ...from.value, pager: pager.value };
        mode.value = count > 1 ? 2 : 3;
      } else mode.value = 3;
    },
    onUpdate: (e) => {
      "worklet";
      if (closing.value || pinching.value) return;
      if (mode.value === 1) {
        const b = bounds(scale.value);
        tx.value = rubber(from.value.x + e.translationX, b.x.min, b.x.max);
        ty.value = rubber(from.value.y + e.translationY, b.y.min, b.y.max);
      } else if (mode.value === 2) {
        const x = from.value.pager + e.translationX;
        const min = -(count - 1) * step;
        pager.value = x > 0 ? x * 0.3 : x < min ? min + (x - min) * 0.3 : x;
      } else if (mode.value === 3) {
        dragX.value = e.translationX;
        dragY.value = e.translationY;
      }
    },
    onDeactivate: (e) => {
      "worklet";
      const was = mode.value;
      mode.value = 0;
      if (closing.value) return;
      if (was === 1) {
        const b = bounds(scale.value);
        tx.value = withDecay({ velocity: e.velocityX, clamp: [b.x.min, b.x.max], rubberBandEffect: true });
        ty.value = withDecay({ velocity: e.velocityY, clamp: [b.y.min, b.y.max], rubberBandEffect: true });
      } else if (was === 2) {
        const at = current.value;
        const moved = -pager.value / step - at;
        let to = at;
        if (moved > 0.25 || (e.velocityX < -400 && moved > 0)) to = at + 1;
        else if (moved < -0.25 || (e.velocityX > 400 && moved < 0)) to = at - 1;
        to = Math.max(0, Math.min(count - 1, to));
        pager.value = withSpring(-to * step, { ...PAGE_SPRING, velocity: e.velocityX });
        if (to !== at) {
          current.value = to;
          scheduleOnRN(settle, to);
        }
      } else if (was === 3) {
        if (Math.abs(e.translationY) > DISMISS_DISTANCE || Math.abs(e.velocityY) > DISMISS_VELOCITY) close();
        else {
          dragX.value = withSpring(0, SPRING);
          dragY.value = withSpring(0, SPRING);
        }
      }
    },
  });

  const pinch = usePinchGesture({
    onActivate: (e) => {
      "worklet";
      if (closing.value) return;
      pinching.value = true;
      // A pinch takes over from a swipe or a pull that was under way.
      if (mode.value === 2) pager.value = withSpring(-current.value * step, PAGE_SPRING);
      if (mode.value === 3) {
        dragX.value = withSpring(0, SPRING);
        dragY.value = withSpring(0, SPRING);
      }
      mode.value = 0;
      cancelAnimation(tx);
      cancelAnimation(ty);
      cancelAnimation(scale);
      from.value = { ...from.value, x: tx.value, y: ty.value, scale: scale.value, fx: e.focalX, fy: e.focalY };
    },
    onUpdate: (e) => {
      "worklet";
      if (!pinching.value) return;
      const f = from.value;
      const s = Math.max(0.5, Math.min(MAX_SCALE * 1.5, f.scale * e.scale));
      // The point of the image under the fingers when the pinch began stays under them.
      const px = (f.fx - cx - f.x) / f.scale;
      const py = (f.fy - cy - f.y) / f.scale;
      scale.value = s;
      tx.value = e.focalX - cx - px * s;
      ty.value = e.focalY - cy - py * s;
    },
    onFinalize: () => {
      "worklet";
      if (!pinching.value) return;
      pinching.value = false;
      if (closing.value) return;
      const s = Math.max(1, Math.min(MAX_SCALE, scale.value));
      const k = s / scale.value;
      const b = bounds(s);
      scale.value = withSpring(s, SPRING);
      tx.value = withSpring(clamp(tx.value * k, b.x.min, b.x.max), SPRING);
      ty.value = withSpring(clamp(ty.value * k, b.y.min, b.y.max), SPRING);
    },
  });

  const doubleTap = useTapGesture({
    numberOfTaps: 2,
    onActivate: (e) => {
      "worklet";
      if (closing.value) return;
      if (scale.value > 1.01) {
        scale.value = withSpring(1, SPRING);
        tx.value = withSpring(0, SPRING);
        ty.value = withSpring(0, SPRING);
        return;
      }
      // Zoom in on the tapped point.
      const s = DOUBLE_TAP_SCALE;
      const b = bounds(s);
      scale.value = withSpring(s, SPRING);
      tx.value = withSpring(clamp((cx - e.x) * (s - 1), b.x.min, b.x.max), SPRING);
      ty.value = withSpring(clamp((cy - e.y) * (s - 1), b.y.min, b.y.max), SPRING);
    },
  });

  const singleTap = useTapGesture({
    onActivate: () => {
      "worklet";
      if (!closing.value) scheduleOnRN(toggleChrome);
    },
  });

  const taps = useExclusiveGestures(doubleTap, singleTap);
  const gesture = useSimultaneousGestures(pinch, pan, taps);

  const pull = () => {
    "worklet";
    return Math.min(Math.hypot(dragX.value, dragY.value) / (H * 0.4), 1);
  };
  const backdrop = useAnimatedStyle(() => ({ opacity: shown.value * (1 - pull() * 0.85) }));
  const strip = useAnimatedStyle(() => ({ transform: [{ translateX: pager.value }] }));
  const bar = useAnimatedStyle(() => ({ opacity: controls.value * shown.value * (1 - Math.min(pull() * 4, 1)) }));

  const first = Math.max(0, index - 2);
  const pages = images.slice(first, index + 3).map((_, k) => first + k);
  const caption = images[index]?.alt.trim();

  return (
    <Modal visible transparent animationType="none" statusBarTranslucent navigationBarTranslucent supportedOrientations={["portrait", "landscape"]} onRequestClose={() => close()}>
      <GestureHandlerRootView style={StyleSheet.absoluteFill}>
        <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: c.thread }, backdrop]} />
        <GestureDetector gesture={gesture}>
          <View style={StyleSheet.absoluteFill} accessibilityViewIsModal>
            <Animated.View style={[StyleSheet.absoluteFill, strip]}>
              {pages.map((i) => (
                <View key={i} style={[s.page, { left: i * step, width: W, height: H }]}>
                  <Page
                    image={images[i]!}
                    fitted={fitOf(i)}
                    known={!!sizes[i]}
                    active={i === index}
                    outlineColor={outlineColor}
                    origin={morphs && i === start ? origin : undefined}
                    preview={i === start ? preview : undefined}
                    values={{ scale, tx, ty, dragX, dragY, shown, lift, H }}
                    onSize={(width, height, type) => setSizes((all) => (all[i]?.width === width && all[i]?.height === height ? all : { ...all, [i]: { width, height, type } }))}
                  />
                </View>
              ))}
            </Animated.View>
          </View>
        </GestureDetector>
        <Animated.View pointerEvents={chrome ? "box-none" : "none"} style={[s.top, { paddingTop: insets.top + 4, paddingLeft: insets.left + 8, paddingRight: insets.right + 8 }, bar]}>
          <BarButton icon="xmark" label="Close" onPress={() => close()} />
          {count > 1 ? (
            <Text style={[s.counter, { color: c.text }]} accessibilityLiveRegion="polite">
              {index + 1} of {count}
            </Text>
          ) : (
            <View style={s.flex} />
          )}
          <BarButton icon="square.and.arrow.up" label="Share" onPress={() => void share(images[index]!, sizes[index]?.type)} />
        </Animated.View>
        {!!caption && (
          <Animated.View pointerEvents="none" style={[s.bottom, { paddingBottom: insets.bottom + 12, paddingLeft: insets.left + 24, paddingRight: insets.right + 24 }, bar]}>
            <Text numberOfLines={2} style={[s.caption, { color: c.muted }]}>
              {caption}
            </Text>
          </Animated.View>
        )}
      </GestureHandlerRootView>
    </Modal>
  );
}

type Values = {
  scale: SharedValue<number>;
  tx: SharedValue<number>;
  ty: SharedValue<number>;
  dragX: SharedValue<number>;
  dragY: SharedValue<number>;
  shown: SharedValue<number>;
  lift: SharedValue<number>;
  H: number;
};

/**
 * One image, fitted to the screen. The active one carries the zoom, the pan and the pull; the one that was tapped also grows out of
 * its thumbnail (`lift` 0 → 1). A frame with the image's own shape crops it like the thumbnail did while it grows.
 */
function Page({
  image,
  fitted,
  known,
  active,
  outlineColor,
  origin,
  preview,
  values,
  onSize,
}: {
  image: ViewerImage;
  fitted: Rect;
  known: boolean;
  active: boolean;
  outlineColor: string;
  origin?: Rect;
  preview?: ImageSource;
  values: Values;
  onSize: (width: number, height: number, type?: string) => void;
}) {
  const { scale, tx, ty, dragX, dragY, shown, lift, H } = values;
  const frame = useAnimatedStyle(() => {
    const p = origin ? lift.value : 1;
    const o = origin ?? fitted;
    const pull = Math.min(Math.hypot(dragX.value, dragY.value) / H, 1);
    const zoom = active ? scale.value * (1 - pull * 0.35) : 1;
    return {
      left: interpolate(p, [0, 1], [o.x, fitted.x]),
      top: interpolate(p, [0, 1], [o.y, fitted.y]),
      width: interpolate(p, [0, 1], [o.width, fitted.width]),
      height: interpolate(p, [0, 1], [o.height, fitted.height]),
      borderRadius: FRAME_RADIUS,
      opacity: origin ? 1 : shown.value,
      transform: active ? [{ translateX: tx.value + dragX.value }, { translateY: ty.value + dragY.value }, { scale: zoom }] : [{ translateX: 0 }, { translateY: 0 }, { scale: 1 }],
    };
  });
  // With the shape known the frame has it exactly, so filling it crops nothing (and crops like the thumbnail while it grows).
  const fitMode = known ? "cover" : "contain";
  return (
    <Animated.View style={[s.frame, frame]}>
      <Image
        source={image.source}
        placeholder={preview ?? image.placeholder}
        placeholderContentFit={fitMode}
        contentFit={fitMode}
        transition={0}
        priority={active ? "high" : "normal"}
        recyclingKey={image.source.uri}
        allowDownscaling={false}
        accessibilityLabel={image.alt}
        style={StyleSheet.absoluteFill}
        onLoad={(e) => onSize(e.source.width, e.source.height, e.source.mediaType ?? undefined)}
      />
      {known && <View pointerEvents="none" style={[StyleSheet.absoluteFill, s.outline, { borderColor: outlineColor }]} />}
    </Animated.View>
  );
}

function BarButton({ icon, label, onPress }: { icon: SFSymbol; label: string; onPress: () => void }) {
  const c = useColors();
  // On iOS SwiftUI's own round button: Liquid Glass on iOS 26, bordered before it.
  if (Platform.OS === "ios") return <NativeCircleButton symbol={icon} label={label} onPress={onPress} />;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} hitSlop={6} style={({ pressed }) => [s.button, { backgroundColor: c.fill, opacity: pressed ? 0.6 : 1 }]}>
      <SymbolView name={icon} size={17} weight="medium" tintColor={c.text} />
    </Pressable>
  );
}

/** The largest box with the image's shape that fits inside the viewer's stage, centred; the whole stage while the shape is unknown. */
function fit(size: { width: number; height: number } | undefined, stage: Rect): Rect {
  if (!size) return stage;
  const k = Math.min(stage.width / size.width, stage.height / size.height);
  const width = size.width * k;
  const height = size.height * k;
  return { x: stage.x + (stage.width - width) / 2, y: stage.y + (stage.height - height) / 2, width, height };
}

/** Pan limits along one axis for an image centered at `center` with half-size `half` inside a viewport of `total`. */
function span(half: number, center: number, total: number) {
  "worklet";
  if (half > total / 2) return { min: total - center - half, max: half - center };
  const shift = Math.min(0, total - center - half) + Math.max(0, half - center);
  return { min: shift, max: shift };
}

function clamp(v: number, min: number, max: number) {
  "worklet";
  return Math.max(min, Math.min(max, v));
}

/** Past the edge, the image follows the finger at a third of the pace. */
function rubber(v: number, min: number, max: number) {
  "worklet";
  if (v > max) return max + (v - max) / 3;
  if (v < min) return min + (v - min) / 3;
  return v;
}

const EXTENSIONS: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/heic": "heic" };

/** The share sheet (Save Image, Copy, Messages…) with the image as a file named for its type, so iOS treats it as a photo. */
async function share(image: ViewerImage, type?: string) {
  try {
    const dir = new Directory(Paths.cache, "shared-images");
    dir.create({ idempotent: true, intermediates: true });
    const { uri, headers } = image.source;
    const inline = /^data:([^;,]+);base64,/.exec(uri);
    const ext = EXTENSIONS[(inline?.[1] ?? type ?? "").toLowerCase()] ?? "png";
    const name = (
      image.alt
        .replace(/[^\w.-]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 60) || "image"
    ).replace(/\.\w+$/, "");
    const file = new File(dir, name + "." + ext);
    if (file.exists) file.delete();
    if (inline) {
      file.create();
      void file.write(toByteArray(uri.slice(inline[0].length)));
    } else await File.downloadFileAsync(uri, file, { headers });
    await Share.share({ url: file.uri });
  } catch {
    // Dismissing the sheet or a failed download leaves the viewer as it was.
  }
}

const s = StyleSheet.create({
  page: { position: "absolute", top: 0 },
  frame: { position: "absolute", overflow: "hidden" },
  outline: { borderRadius: FRAME_RADIUS, borderWidth: StyleSheet.hairlineWidth },
  top: { position: "absolute", top: 0, left: 0, right: 0, flexDirection: "row", alignItems: "center", gap: 12 },
  bottom: { position: "absolute", left: 0, right: 0, bottom: 0, alignItems: "center" },
  button: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center" },
  counter: { flex: 1, textAlign: "center", fontSize: size.small, fontVariant: ["tabular-nums"] },
  caption: { fontSize: size.small, textAlign: "center" },
  flex: { flex: 1 },
});

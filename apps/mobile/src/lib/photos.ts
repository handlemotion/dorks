import { requireOptionalNativeModule, type NativeModule } from "expo";

/** A photo file ready to upload: PNG, WebP or GIF as picked, anything else (HEIC, a Live Photo's still, a camera shot) as JPEG. */
export type Photo = { uri: string; mime: string; name: string; width: number; height: number };

/** A photo ticked in the sheet, its file ready, or why it could not be read. */
export type LoadedPhoto = (Photo & { id: string }) | { id: string; error: string };

export type PhotoSheetHeightEvent = {
  height: number;
  duration: number;
  interactive: boolean;
  fullHeight: number;
};

type Events = {
  onPick: (e: { session: number; id: string; name: string }) => void;
  onRemove: (e: { session: number; id: string }) => void;
  onLoad: (e: LoadedPhoto & { session: number }) => void;
  onHeight: (e: { session: number; height: number; duration: number; interactive?: boolean; fullHeight?: number }) => void;
  onAction: (e: { session: number; action: string }) => void;
};

declare class PhotoPicker extends NativeModule<Events> {
  open(options: { session: number; limit: number; selected: string[] }): Promise<void>;
  close(): void;
  takePhoto(): Promise<Photo | null>;
}

/** The app's own picker (modules/photo-picker): in the iOS build only. */
const native = requireOptionalNativeModule<PhotoPicker>("DorksPhotoPicker");

const missing = () => new Error("Photos can be attached in the iPhone app.");

let sessions = 0;

/**
 * Opens the system Photos picker in a half sheet (no photo-library permission: the picker runs outside the app). Each tick reaches
 * `pick` at once, with the photo's library id; `load` follows when its file is ready, and `remove` when it is unticked. `selected`
 * are the ids already attached, shown ticked. Resolves when the sheet closes; files still loading then keep arriving.
 */
export function openPhotoSheet({
  limit,
  selected,
  pick,
  remove,
  load,
  camera,
}: {
  limit: number;
  selected: string[];
  pick: (id: string, name: string) => void;
  remove: (id: string) => void;
  load: (photo: LoadedPhoto) => void;
  camera?: () => void;
}): Promise<void> {
  if (!native) return Promise.reject(missing());
  const picker = native;
  const session = ++sessions;
  const pending = new Set<string>();
  let open = true;
  const end = () => {
    if (open || pending.size) return;
    for (const s of subs) s.remove();
  };
  const subs = [
    picker.addListener("onPick", (e) => {
      if (e.session !== session) return;
      pending.add(e.id);
      pick(e.id, e.name);
    }),
    picker.addListener("onRemove", (e) => {
      if (e.session !== session) return;
      pending.delete(e.id);
      remove(e.id);
      end();
    }),
    picker.addListener("onLoad", ({ session: from, ...photo }) => {
      if (from !== session || !pending.delete(photo.id)) return;
      load(photo);
      end();
    }),
    picker.addListener("onAction", (e) => {
      if (e.session !== session) return;
      if (e.action === "camera") camera?.();
    }),
  ];
  return picker.open({ session, limit, selected }).finally(() => {
    open = false;
    end();
  });
}

/** Dismisses the keyboard-style photo tray if it is currently open. */
export function closePhotoSheet() {
  native?.close?.();
}

let activePhotoSheet = false;

/** Whether the photo attachment tray is currently open. */
export function isPhotoSheetOpen(): boolean {
  return activePhotoSheet;
}

/** Subscribes to the photo tray's height changes so the composer lifts smoothly above it like a keyboard. */
export function subscribePhotoSheetHeight(cb: (event: PhotoSheetHeightEvent) => void): () => void {
  if (!native) return () => {};
  const sub = native.addListener("onHeight", (e) => {
    activePhotoSheet = e.height > 0;
    cb({
      height: e.height,
      duration: e.duration,
      interactive: e.interactive === true,
      fullHeight: e.fullHeight && e.fullHeight > 0 ? e.fullHeight : e.height,
    });
  });
  return () => sub.remove();
}

/** The system camera, for one photo (it asks for the camera the first time); null when cancelled. */
export function takePhoto(): Promise<Photo | null> {
  return native ? native.takePhoto() : Promise.reject(missing());
}

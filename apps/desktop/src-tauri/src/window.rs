//! Window chrome glue: the traffic-light buttons, the theme and the two modes (`onboarding`, `app`). The decisions (geometry,
//! frame sanity) are in `dorks_shell_core::window`.
//!
//! Everything here that touches AppKit must run on the main thread: `show_main` does, and `set_window_mode` is a plain
//! (non-async) command, which Tauri runs on the main thread.

use std::sync::atomic::Ordering;
use std::time::Duration;

use dorks_shell_core::window::{centered, Rect, WindowFrame, WindowMode, WindowTheme};
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, WebviewWindow};

use crate::boot;
use crate::state::AppState;

/// A burst of move/resize events is written to disk once, this long after the last one.
const FRAME_SAVE_DELAY: Duration = Duration::from_millis(600);

#[cfg(target_os = "macos")]
pub fn traffic_light_position() -> LogicalPosition<f64> {
    let (x, y) = dorks_shell_core::window::TRAFFIC_LIGHTS_POSITION;
    LogicalPosition::new(x, y)
}

/// Finishes a freshly built (still hidden) main window: mode geometry, then shows it. Main thread.
pub fn finish(app: &AppHandle, window: &WebviewWindow, mode: WindowMode) {
    native::install_sidebar_glass(window);
    // Installed second so it lands under the sidebar glass.
    native::install_page_glass(window);
    #[cfg(target_os = "macos")]
    sync_backdrop(app);
    apply_mode(app, window, mode);
    let _ = window.show();
    if !verification_mode() {
        let _ = window.set_focus();
    }
    log_state(window, "opened");
}

/// Switches the window to `mode`: size, resizability, centring or the remembered frame, and the traffic lights. Main thread.
pub fn apply_mode(app: &AppHandle, window: &WebviewWindow, mode: WindowMode) {
    let spec = mode.spec();
    let logical = |(w, h): (f64, f64)| LogicalSize::new(w, h);
    if spec.resizable {
        let _ = window.set_max_size(None::<LogicalSize<f64>>);
        let _ = window.set_min_size(Some(logical(spec.min_size)));
        let _ = window.set_resizable(true);
        let _ = window.set_maximizable(true);
        let frame = app.state::<AppState>().settings.lock().unwrap().window_frame;
        match frame.and_then(|f| f.restorable(spec.min_size, &screens(app))) {
            Some(f) => {
                let _ = window.set_size(LogicalSize::new(f.width as f64, f.height as f64));
                let _ = window.set_position(LogicalPosition::new(f.x as f64, f.y as f64));
            }
            None => {
                let _ = window.set_size(logical(spec.size));
                center(window, spec.size);
            }
        }
    } else {
        // Fixed: the min/max pair is what stops a programmatic or keyboard resize; `resizable` removes the grab handles.
        let _ = window.set_min_size(Some(logical(spec.size)));
        let _ = window.set_max_size(Some(logical(spec.size)));
        let _ = window.set_resizable(false);
        let _ = window.set_maximizable(false);
        let _ = window.set_size(logical(spec.size));
        center(window, spec.size);
    }
    native::set_traffic_lights_hidden(window, !spec.traffic_lights);
    if verification_mode() {
        park(window);
    }
}

/// `DORKS_WINDOW_NOFOCUS=1`: for automated checks only. The app runs without a Dock icon, the window never takes focus, sits
/// below every other window and is parked so that all but a corner of it is off the screen, so a verification run does not
/// cover or interrupt the person using the Mac. The window still exists and can be captured with `screencapture -l <id>`.
pub const ENV_NOFOCUS: &str = "DORKS_WINDOW_NOFOCUS";

pub fn verification_mode() -> bool {
    std::env::var(ENV_NOFOCUS).is_ok_and(|v| !matches!(v.trim(), "" | "0" | "false"))
}

/// Moves the window to the bottom-right corner of its screen, leaving a 40 pt sliver visible (AppKit will not keep a titled
/// window fully off-screen), and keeps it below everything else.
fn park(window: &WebviewWindow) {
    let _ = window.set_always_on_bottom(true);
    let Some(monitor) = window.current_monitor().ok().flatten().or_else(|| window.primary_monitor().ok().flatten()) else { return };
    let scale = monitor.scale_factor();
    let (pos, size) = (monitor.position().to_logical::<f64>(scale), monitor.size().to_logical::<f64>(scale));
    let _ = window.set_position(LogicalPosition::new(pos.x + size.width - 40.0, pos.y + size.height - 40.0));
}

/// One line saying what the window looks like to AppKit, so the chrome can be checked from the log without looking at it.
pub fn log_state(window: &WebviewWindow, why: &str) {
    eprintln!("dorks: window {why}: {}", native::describe(window));
}

/// Centres `size` (logical) in the usable area (menu bar and Dock excluded) of the screen the window is on. Tauri's own
/// `center()` reads the window's current size, which still is the old one right after `set_size`, so it would centre the
/// wrong rectangle.
fn center(window: &WebviewWindow, size: (f64, f64)) {
    let Some(monitor) = window.current_monitor().ok().flatten().or_else(|| window.primary_monitor().ok().flatten()) else {
        let _ = window.center();
        return;
    };
    let scale = monitor.scale_factor();
    let area = monitor.work_area();
    let (pos, dim) = (area.position.to_logical::<f64>(scale), area.size.to_logical::<f64>(scale));
    let rect = Rect { x: pos.x.round() as i32, y: pos.y.round() as i32, width: dim.width.round() as u32, height: dim.height.round() as u32 };
    let (x, y) = centered(size, rect);
    let _ = window.set_position(LogicalPosition::new(x as f64, y as f64));
}

/// `Some` for an explicit appearance, `None` to follow macOS.
pub fn tauri_theme(theme: WindowTheme) -> Option<tauri::Theme> {
    match theme {
        WindowTheme::Light => Some(tauri::Theme::Light),
        WindowTheme::Dark => Some(tauri::Theme::Dark),
        WindowTheme::System => None,
    }
}

/// The colour behind the page: the theme's `--app`. On macOS, `system` takes the one macOS shows now, since the window there is
/// opaque and always has a colour (`boot::show_main`); elsewhere `system` leaves the platform default.
fn backdrop(window: &WebviewWindow, theme: WindowTheme) -> Option<tauri::window::Color> {
    let resolved = match theme {
        WindowTheme::System if cfg!(target_os = "macos") => match window.theme() {
            Ok(tauri::Theme::Dark) => WindowTheme::Dark,
            _ => WindowTheme::Light,
        },
        other => other,
    };
    resolved.backdrop().map(|(r, g, b)| tauri::window::Color(r, g, b, 255))
}

/// The colour the window is built with, before it can say which appearance `system` resolves to; `finish` corrects it before the
/// window shows.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn opening_backdrop(theme: WindowTheme) -> tauri::window::Color {
    let (r, g, b) = theme.backdrop().or(WindowTheme::Light.backdrop()).unwrap_or((255, 255, 255));
    tauri::window::Color(r, g, b, 255)
}

/// Repaints the window's colour for the remembered theme: before the window first shows, and when macOS switches appearance while
/// the theme follows it. Main thread.
pub fn sync_backdrop(app: &AppHandle) {
    let theme = app.state::<AppState>().settings.lock().unwrap().window_theme;
    if let Some(window) = app.get_webview_window("main") {
        if let Some(color) = backdrop(&window, theme) {
            let _ = window.set_background_color(Some(color));
        }
    }
}

/// The `set_window_theme` command: the window takes the app's appearance, which is what the title bar and the page's
/// `prefers-color-scheme` follow. Remembered for the next launch. Main thread.
pub fn set_theme(app: &AppHandle, theme: WindowTheme) -> Result<(), String> {
    app.state::<AppState>().settings.lock().unwrap().window_theme = theme;
    if let Some(window) = app.get_webview_window("main") {
        window.set_theme(tauri_theme(theme)).map_err(|e| format!("cannot change the window theme: {e}"))?;
        if let Some(color) = backdrop(&window, theme) {
            window.set_background_color(Some(color)).map_err(|e| format!("cannot change the window colour: {e}"))?;
        }
        log_state(&window, &format!("theme {theme}"));
    }
    flush(app);
    Ok(())
}

/// The `set_sidebar_width` command: the docked sidebar's width in points, 0 while none shows. The glass behind the webview
/// takes exactly that column, so the sidebar's clear page pixels sit on it. Main thread.
pub fn set_sidebar_width(app: &AppHandle, width: f64) {
    if let Some(window) = app.get_webview_window("main") {
        native::set_sidebar_glass(&window, if width.is_finite() { width.max(0.0) } else { 0.0 });
    }
}

/// The `set_page_glass` command: whether the page shows the full-window glass. The web side asks for it only while its frame
/// draws a see-through page card. Main thread.
pub fn set_page_glass(app: &AppHandle, on: bool) {
    if let Some(window) = app.get_webview_window("main") {
        native::set_page_glass(&window, on);
    }
}

/// Called for the `Focused` event: AppKit can bring hidden buttons back (full screen, theme changes), so re-assert the mode.
pub fn reassert(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else { return };
    let mode = *app.state::<AppState>().window_mode.lock().unwrap();
    native::set_traffic_lights_hidden(&window, !mode.spec().traffic_lights);
}

/// The `set_window_mode` command: remembers the mode (so the next launch opens in it), re-chromes the window, and tells the
/// page (`window.__DORKS__.chrome`, mirrored onto `<html>`). Main thread.
pub fn set_mode(app: &AppHandle, mode: WindowMode) {
    let state = app.state::<AppState>();
    let remembered = std::mem::replace(&mut state.settings.lock().unwrap().window_mode, mode) == mode;
    let current = std::mem::replace(&mut *state.window_mode.lock().unwrap(), mode) == mode;
    if remembered && current {
        return;
    }
    if let Some(window) = app.get_webview_window("main") {
        apply_mode(app, &window, mode);
        log_state(&window, &format!("mode {mode}"));
    }
    flush(app);
    boot::publish_config(app);
}

/// Remembers the app-mode frame (debounced). Ignored in onboarding, minimised and full screen.
pub fn remember_frame(app: &AppHandle) {
    let state = app.state::<AppState>();
    if *state.window_mode.lock().unwrap() != WindowMode::App {
        return;
    }
    let Some(window) = app.get_webview_window("main") else { return };
    if window.is_minimized().unwrap_or(false) || window.is_fullscreen().unwrap_or(false) {
        return;
    }
    let (Ok(scale), Ok(pos), Ok(size)) = (window.scale_factor(), window.outer_position(), window.inner_size()) else { return };
    let (pos, size) = (pos.to_logical::<f64>(scale), size.to_logical::<f64>(scale));
    let frame = WindowFrame { x: pos.x.round() as i32, y: pos.y.round() as i32, width: size.width.round() as u32, height: size.height.round() as u32 };
    {
        let mut settings = state.settings.lock().unwrap();
        if settings.window_frame == Some(frame) {
            return;
        }
        settings.window_frame = Some(frame);
    }
    let generation = state.frame_gen.fetch_add(1, Ordering::SeqCst) + 1;
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(FRAME_SAVE_DELAY).await;
        if app.state::<AppState>().frame_gen.load(Ordering::SeqCst) == generation {
            flush(&app);
        }
    });
}

/// Writes the settings (mode and frame included) to disk now.
pub fn flush(app: &AppHandle) {
    let state = app.state::<AppState>();
    let settings = state.settings.lock().unwrap().clone();
    if let Err(e) = settings.save(&state.paths.settings_file()) {
        eprintln!("dorks: cannot save settings: {e}");
    }
}

fn screens(app: &AppHandle) -> Vec<Rect> {
    app.available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|m| {
            let scale = m.scale_factor();
            let (pos, size) = (m.position().to_logical::<f64>(scale), m.size().to_logical::<f64>(scale));
            Rect { x: pos.x.round() as i32, y: pos.y.round() as i32, width: size.width.round() as u32, height: size.height.round() as u32 }
        })
        .collect()
}

#[cfg(target_os = "macos")]
mod native {
    use std::cell::RefCell;

    use objc2::rc::Retained;
    use objc2::MainThreadOnly;
    use objc2_app_kit::{
        NSAppearanceCustomization, NSAutoresizingMaskOptions, NSView, NSVisualEffectBlendingMode, NSVisualEffectMaterial, NSVisualEffectState,
        NSVisualEffectView, NSWindow, NSWindowButton, NSWindowOrderingMode,
    };
    use tauri::WebviewWindow;

    thread_local! {
        /// The glass behind the docked sidebar. AppKit objects live on the main thread, and so does this.
        static SIDEBAR_GLASS: RefCell<Option<Retained<NSView>>> = const { RefCell::new(None) };
        /// The glass behind the whole page, under the sidebar glass. Main thread too.
        static PAGE_GLASS: RefCell<Option<Retained<NSView>>> = const { RefCell::new(None) };
    }

    fn ns_window(window: &WebviewWindow) -> Option<&NSWindow> {
        let ptr = window.ns_window().ok()?;
        // SAFETY: Tauri hands out the live NSWindow of this window; we only message it on the main thread.
        (!ptr.is_null()).then(|| unsafe { &*(ptr as *const NSWindow) })
    }

    /// Puts the (hidden, zero-width) sidebar material under every other view of the window's content: the webview draws over it.
    pub fn install_sidebar_glass(window: &WebviewWindow) {
        let Some(content) = ns_window(window).and_then(|w| w.contentView()) else { return };
        SIDEBAR_GLASS.with_borrow_mut(|slot| {
            if slot.is_some() {
                return;
            }
            let view = NSVisualEffectView::new(content.mtm());
            view.setMaterial(NSVisualEffectMaterial::Sidebar);
            // Sample the desktop and other windows, including while Dorks is unfocused.
            view.setBlendingMode(NSVisualEffectBlendingMode::BehindWindow);
            view.setState(NSVisualEffectState::Active);
            // Leave the view fully opaque: below an alpha of 1 AppKit blends the whole material with the bare window, so the sharp
            // desktop shows through and the sidebar loses its frosting.
            let mut frame = content.bounds();
            frame.size.width = 0.0;
            view.setFrame(frame);
            view.setHidden(true);
            // Pinned to the left edge at full height: a window resize keeps its width and stretches its height.
            view.setAutoresizingMask(NSAutoresizingMaskOptions::ViewHeightSizable | NSAutoresizingMaskOptions::ViewMaxXMargin);
            content.addSubview_positioned_relativeTo(&view, NSWindowOrderingMode::Below, None);
            *slot = Some(Retained::into_super(view));
        });
    }

    /// Puts the (hidden) page material under everything, the sidebar glass included: the frame's see-through page card frosts
    /// over it. It follows the window's active state, so while Dorks is in the background AppKit draws it flat and stops sampling
    /// what is behind the window; the sidebar glass stays active on its narrow column.
    pub fn install_page_glass(window: &WebviewWindow) {
        let Some(content) = ns_window(window).and_then(|w| w.contentView()) else { return };
        PAGE_GLASS.with_borrow_mut(|slot| {
            if slot.is_some() {
                return;
            }
            let view = NSVisualEffectView::new(content.mtm());
            view.setMaterial(NSVisualEffectMaterial::Sidebar);
            view.setBlendingMode(NSVisualEffectBlendingMode::BehindWindow);
            view.setState(NSVisualEffectState::FollowsWindowActiveState);
            view.setFrame(content.bounds());
            view.setHidden(true);
            view.setAutoresizingMask(NSAutoresizingMaskOptions::ViewWidthSizable | NSAutoresizingMaskOptions::ViewHeightSizable);
            content.addSubview_positioned_relativeTo(&view, NSWindowOrderingMode::Below, None);
            *slot = Some(Retained::into_super(view));
        });
    }

    pub fn set_page_glass(window: &WebviewWindow, on: bool) {
        let Some(content) = ns_window(window).and_then(|w| w.contentView()) else { return };
        PAGE_GLASS.with_borrow(|slot| {
            let Some(view) = slot else { return };
            view.setFrame(content.bounds());
            view.setHidden(!on);
        });
    }

    pub fn set_sidebar_glass(window: &WebviewWindow, width: f64) {
        let Some(content) = ns_window(window).and_then(|w| w.contentView()) else { return };
        SIDEBAR_GLASS.with_borrow(|slot| {
            let Some(view) = slot else { return };
            let mut frame = content.bounds();
            frame.origin.x = 0.0;
            frame.size.width = width.min(frame.size.width);
            view.setFrame(frame);
            view.setHidden(width <= 0.0);
        });
    }

    /// What AppKit has for the window right now, for the log: shadow, opacity, whether the three buttons are hidden, the
    /// resolved appearance, and the frame in points.
    pub fn describe(window: &WebviewWindow) -> String {
        let Ok(ptr) = window.ns_window() else { return "no NSWindow".into() };
        if ptr.is_null() {
            return "no NSWindow".into();
        }
        // SAFETY: as in `set_traffic_lights_hidden`.
        let ns_window: &NSWindow = unsafe { &*(ptr as *const NSWindow) };
        let hidden = |kind| ns_window.standardWindowButton(kind).map(|b| b.isHidden());
        let frame = ns_window.frame();
        format!(
            "shadow={} opaque={} buttons_hidden={:?}/{:?}/{:?} appearance={} frame={:.0}x{:.0}@{:.0},{:.0}",
            ns_window.hasShadow(),
            ns_window.isOpaque(),
            hidden(NSWindowButton::CloseButton),
            hidden(NSWindowButton::MiniaturizeButton),
            hidden(NSWindowButton::ZoomButton),
            ns_window.effectiveAppearance().name(),
            frame.size.width,
            frame.size.height,
            frame.origin.x,
            frame.origin.y,
        )
    }

    pub fn set_traffic_lights_hidden(window: &WebviewWindow, hidden: bool) {
        let Ok(ptr) = window.ns_window() else { return };
        if ptr.is_null() {
            return;
        }
        // SAFETY: Tauri hands out the live NSWindow of this window; we only message it on the main thread.
        let ns_window: &NSWindow = unsafe { &*(ptr as *const NSWindow) };
        for kind in [NSWindowButton::CloseButton, NSWindowButton::MiniaturizeButton, NSWindowButton::ZoomButton] {
            if let Some(button) = ns_window.standardWindowButton(kind) {
                button.setHidden(hidden);
            }
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod native {
    use tauri::WebviewWindow;

    pub fn install_sidebar_glass(_: &WebviewWindow) {}
    pub fn set_sidebar_glass(_: &WebviewWindow, _: f64) {}
    pub fn install_page_glass(_: &WebviewWindow) {}
    pub fn set_page_glass(_: &WebviewWindow, _: bool) {}
    pub fn set_traffic_lights_hidden(_: &WebviewWindow, _: bool) {}
    pub fn describe(_: &WebviewWindow) -> String {
        "n/a".into()
    }
}

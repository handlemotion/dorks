//! Window chrome, platform independent: the two window modes, the geometry each one wants, the theme, and the sanity checks
//! for a remembered window frame. The Tauri/AppKit glue lives in the parent crate (`src/window.rs`).

use std::fmt;

use serde::{Deserialize, Serialize};

/// What the window is showing. The web app decides (via the `set_window_mode` command) and the shell remembers the last one,
/// so the next launch opens the right chrome before the page has loaded.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum WindowMode {
    /// First-run setup: no traffic lights, fixed size, centred.
    #[default]
    Onboarding,
    /// The real app: traffic lights over the content, resizable, remembers its frame.
    App,
}

impl WindowMode {
    pub fn as_str(self) -> &'static str {
        match self {
            WindowMode::Onboarding => "onboarding",
            WindowMode::App => "app",
        }
    }

    /// Geometry and chrome for this mode (logical points).
    pub fn spec(self) -> ChromeSpec {
        match self {
            WindowMode::Onboarding => ChromeSpec {
                mode: self,
                traffic_lights: false,
                resizable: false,
                size: (920.0, 680.0),
                min_size: (920.0, 680.0),
                titlebar_inset_left: 0.0,
            },
            WindowMode::App => ChromeSpec {
                mode: self,
                traffic_lights: true,
                resizable: true,
                size: (1200.0, 800.0),
                min_size: (900.0, 600.0),
                titlebar_inset_left: TRAFFIC_LIGHTS_INSET_LEFT,
            },
        }
    }
}

impl fmt::Display for WindowMode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Which appearance the window (and with it the title bar and the page's `prefers-color-scheme`) uses. The web app has its own
/// theme switch and reports the active theme here, so the window follows the app, not macOS.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum WindowTheme {
    Light,
    Dark,
    /// Follow macOS (the default until the app says otherwise).
    #[default]
    System,
}

impl WindowTheme {
    pub fn as_str(self) -> &'static str {
        match self {
            WindowTheme::Light => "light",
            WindowTheme::Dark => "dark",
            WindowTheme::System => "system",
        }
    }

    /// The page's `--app` fill in this theme (packages/ui/src/theme.css), painted behind the webview so a window shown before
    /// the page's first paint is the app's colour, not white. `None` for `system`, before the app has said which it shows.
    pub fn backdrop(self) -> Option<(u8, u8, u8)> {
        match self {
            WindowTheme::Light => Some((0xf2, 0xf2, 0xf2)),
            WindowTheme::Dark => Some((0x0e, 0x0e, 0x0e)),
            WindowTheme::System => None,
        }
    }
}

impl fmt::Display for WindowTheme {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Where AppKit puts the buttons (Tauri's inset: x is the close button's left edge) and how much room they take. x lines the
/// close button up with the sidebar's row icons (14pt); y centres the buttons on the header controls, whose centre is 24pt down
/// (AppFrame's 48px strip). Measured on macOS 26: the buttons' centre lands about 2pt below y (26 put them 4pt under the icons).
pub const TRAFFIC_LIGHTS_POSITION: (f64, f64) = (14.0, 22.0);
pub const TRAFFIC_LIGHTS_INSET_LEFT: f64 = 78.0;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ChromeSpec {
    pub mode: WindowMode,
    pub traffic_lights: bool,
    pub resizable: bool,
    pub size: (f64, f64),
    pub min_size: (f64, f64),
    /// Width the web app should leave free at the left of the header for the traffic lights (0 when they are hidden).
    pub titlebar_inset_left: f64,
}

/// What the page is told about its window: `window.__DORKS__.chrome`, plus an attribute and a CSS variable on `<html>`
/// (`@dorks/desktop/shell`'s `ChromeInfo`).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChromeInfo {
    pub mode: WindowMode,
    /// Pixels to keep free at the left of the header for the traffic lights; `--titlebar-inset-left`.
    pub titlebar_inset_left: f64,
}

impl ChromeInfo {
    pub fn of(mode: WindowMode) -> Self {
        Self { mode, titlebar_inset_left: mode.spec().titlebar_inset_left }
    }

    /// JavaScript that mirrors the window chrome onto `<html>`. It runs before the page's own
    /// scripts, when `<html>` may not exist yet, so it retries on `readystatechange`. Safe to run again after a mode change.
    pub fn page_script(&self) -> String {
        let json = serde_json::to_string(self).unwrap_or_else(|_| "{}".into());
        let native_sidebar = cfg!(target_os = "macos");
        format!(
            "(function(c){{var s=function(){{var r=document.documentElement;if(!r)return false;\
r.setAttribute('data-window-mode',c.mode);r.toggleAttribute('data-native-sidebar',{native_sidebar});\
r.style.setProperty('--titlebar-inset-left',c.titlebarInsetLeft+'px');return true;}};\
if(!s())document.addEventListener('readystatechange',s);}})({json});"
        )
    }
}

/// A remembered app-mode window frame, in logical points. Integers so settings stay `Eq`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct WindowFrame {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

/// Enough of the window must be on a screen for the user to grab it.
const MIN_VISIBLE_WIDTH: i64 = 120;
const MIN_VISIBLE_HEIGHT: i64 = 60;

/// Top-left position (logical points) that centres a window of `size` in `area` (a screen's usable area), never above or left
/// of the area's origin. Computed from the size we are about to have, not the one the window still reports mid-resize.
pub fn centered(size: (f64, f64), area: Rect) -> (i32, i32) {
    let x = f64::from(area.x) + (f64::from(area.width) - size.0) / 2.0;
    let y = f64::from(area.y) + (f64::from(area.height) - size.1) / 2.0;
    (x.round().max(f64::from(area.x)) as i32, y.round().max(f64::from(area.y)) as i32)
}

impl WindowFrame {
    /// The frame, clamped to at least `min_size`, or `None` when it is not on any of `screens` (a disconnected monitor, a
    /// corrupt file). `None` means: use the default size and centre.
    pub fn restorable(self, min_size: (f64, f64), screens: &[Rect]) -> Option<WindowFrame> {
        let frame = WindowFrame { width: self.width.max(min_size.0.ceil() as u32), height: self.height.max(min_size.1.ceil() as u32), ..self };
        screens.iter().any(|s| overlap(frame, *s)).then_some(frame)
    }
}

fn overlap(frame: WindowFrame, screen: Rect) -> bool {
    let left = i64::from(frame.x).max(i64::from(screen.x));
    let right = (i64::from(frame.x) + i64::from(frame.width)).min(i64::from(screen.x) + i64::from(screen.width));
    let top = i64::from(frame.y).max(i64::from(screen.y));
    let bottom = (i64::from(frame.y) + i64::from(frame.height)).min(i64::from(screen.y) + i64::from(screen.height));
    right - left >= MIN_VISIBLE_WIDTH && bottom - top >= MIN_VISIBLE_HEIGHT
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCREEN: Rect = Rect { x: 0, y: 0, width: 1728, height: 1117 };

    #[test]
    fn centring_uses_the_new_size_and_stays_inside_the_usable_area() {
        let area = Rect { x: 0, y: 38, width: 1680, height: 1012 };
        assert_eq!(centered((1200.0, 800.0), area), (240, 144));
        assert_eq!(centered((920.0, 680.0), area), (380, 204));
        let second = Rect { x: -1920, y: 0, width: 1920, height: 1080 };
        assert_eq!(centered((1200.0, 800.0), second), (-1560, 140));
        // Bigger than the area: pinned to its top-left corner, never off-screen to the left or above.
        assert_eq!(centered((2000.0, 1200.0), area), (0, 38));
    }

    #[test]
    fn a_remembered_frame_is_restored_only_when_it_is_on_a_screen() {
        let min = (900.0, 600.0);
        let ok = WindowFrame { x: 100, y: 80, width: 1300, height: 900 };
        assert_eq!(ok.restorable(min, &[SCREEN]), Some(ok));

        let tiny = WindowFrame { x: 100, y: 80, width: 100, height: 100 };
        assert_eq!(tiny.restorable(min, &[SCREEN]), Some(WindowFrame { x: 100, y: 80, width: 900, height: 600 }));

        let gone = WindowFrame { x: 4000, y: 80, width: 1300, height: 900 };
        assert_eq!(gone.restorable(min, &[SCREEN]), None, "second monitor unplugged");

        let hanging_off = WindowFrame { x: 1700, y: 80, width: 1300, height: 900 };
        assert_eq!(hanging_off.restorable(min, &[SCREEN]), None, "only 28 points of it on screen");

        let mostly_on = WindowFrame { x: 1000, y: 80, width: 1300, height: 900 };
        assert!(mostly_on.restorable(min, &[SCREEN]).is_some());

        assert_eq!(ok.restorable(min, &[]), None);
    }

    #[test]
    fn negative_coordinates_on_a_left_hand_monitor_work() {
        let left = Rect { x: -1920, y: 0, width: 1920, height: 1080 };
        let f = WindowFrame { x: -1800, y: 40, width: 1000, height: 700 };
        assert_eq!(f.restorable((900.0, 600.0), &[left, SCREEN]), Some(f));
    }
}

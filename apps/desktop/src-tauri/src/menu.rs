//! The macOS menu bar: the app menu (About, Check for Updates…, Settings…), File, Edit, View, Go, Window and Help.
//!
//! Items that act on the page (a new session, Settings, the sidebar, back and forward, a page) show the window and send it a
//! `dorks://menu` event naming the command; the page carries it out (`useMenuCommands` in the web app). Shortcuts the page already
//! handles itself (`⌘,`, `⌘B`) reach it first and it consumes them, so a keypress never runs twice. The rest run here.

use dorks_shell_core::contract::EVENT_MENU;
use tauri::menu::{AboutMetadata, IsMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_opener::OpenerExt;

use crate::boot;
use crate::updater::{self, UpdateStatus, Updater};

const REPO_URL: &str = "https://github.com/handlemotion/dorks";

/// Menu item ids. Distinct from the tray's: every menu event reaches every menu listener.
const UPDATE: &str = "menu.update";
const DOCS: &str = "menu.docs";
const CHANGELOG: &str = "menu.changelog";
const REPORT: &str = "menu.report";
const DATA: &str = "menu.data";
const LOG: &str = "menu.log";
const RESTART: &str = "menu.restart";
const RELOAD: &str = "menu.reload";
/// Items the page carries out: the id after `page.` is the `dorks://menu` payload (`MenuCommand` in shell.ts).
const PAGE: &str = "page.";

pub struct MenuItems {
    /// Only in builds that can update themselves.
    update: Option<MenuItem<tauri::Wry>>,
}

/// Builds the menu bar, sets it as the app's and starts handling its items.
pub fn install(app: &AppHandle) -> tauri::Result<()> {
    let menu = build(app)?;
    app.set_menu(menu)?;
    app.on_menu_event(handle);
    Ok(())
}

fn build(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let item = |id: &str, text: &str, accelerator: Option<&str>| MenuItem::with_id(app, id, text, true, accelerator);
    let page = |command: &str, text: &str, accelerator: Option<&str>| MenuItem::with_id(app, format!("{PAGE}{command}"), text, true, accelerator);
    let separator = || PredefinedMenuItem::separator(app);

    let status = app.state::<Updater>().status();
    let update = match status {
        UpdateStatus::Unsupported => None,
        _ => {
            let (text, enabled) = update_line(&status);
            Some(MenuItem::with_id(app, UPDATE, text, enabled, None::<&str>)?)
        }
    };
    let info = app.package_info();
    let about = AboutMetadata {
        name: Some("Dorks".into()),
        version: Some(info.version.to_string()),
        copyright: app.config().bundle.copyright.clone(),
        ..Default::default()
    };
    let (about, settings) = (PredefinedMenuItem::about(app, Some("About Dorks"), Some(about))?, page("settings", "Settings…", Some("CmdOrCtrl+,"))?);
    let (services, hide, hide_others, show_all) =
        (PredefinedMenuItem::services(app, None)?, PredefinedMenuItem::hide(app, None)?, PredefinedMenuItem::hide_others(app, None)?, PredefinedMenuItem::show_all(app, None)?);
    let quit = PredefinedMenuItem::quit(app, Some("Quit Dorks"))?;
    let (s1, s2, s3, s4) = (separator()?, separator()?, separator()?, separator()?);
    let mut app_items: Vec<&dyn IsMenuItem<tauri::Wry>> = vec![&about];
    if let Some(update) = &update {
        app_items.push(update);
    }
    app_items.extend([&s1 as &dyn IsMenuItem<tauri::Wry>, &settings, &s2, &services, &s3, &hide, &hide_others, &show_all, &s4, &quit]);
    let app_menu = Submenu::with_items(app, "Dorks", true, &app_items)?;

    let file = Submenu::with_items(
        app,
        "File",
        true,
        &[
            &page("new-session", "New Worker", Some("CmdOrCtrl+N"))?,
            &page("new-nerd", "New Dork", Some("CmdOrCtrl+Shift+N"))?,
            &separator()?,
            &PredefinedMenuItem::close_window(app, Some("Close Window"))?,
        ],
    )?;
    let edit = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &separator()?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;
    let view = Submenu::with_items(
        app,
        "View",
        true,
        &[
            &item(RELOAD, "Reload", Some("CmdOrCtrl+R"))?,
            &page("toggle-sidebar", "Toggle Sidebar", Some("CmdOrCtrl+B"))?,
            &separator()?,
            &PredefinedMenuItem::fullscreen(app, None)?,
        ],
    )?;
    let go = Submenu::with_items(
        app,
        "Go",
        true,
        &[
            &page("back", "Back", Some("CmdOrCtrl+["))?,
            &page("forward", "Forward", Some("CmdOrCtrl+]"))?,
            &separator()?,
            &page("builds", "Builds", None)?,
            &page("plugins", "Plugins", None)?,
        ],
    )?;
    let window = Submenu::with_items(
        app,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, None)?,
            &separator()?,
            &PredefinedMenuItem::bring_all_to_front(app, None)?,
        ],
    )?;
    let help = Submenu::with_items(
        app,
        "Help",
        true,
        &[
            &item(DOCS, "Dorks Docs", None)?,
            &item(CHANGELOG, "What’s New", None)?,
            &item(REPORT, "Report a Problem…", None)?,
            &separator()?,
            &item(DATA, "Open Data Folder", None)?,
            &item(LOG, "Show Server Log", None)?,
            &item(RESTART, "Restart Server", None)?,
        ],
    )?;
    #[cfg(target_os = "macos")]
    {
        window.set_as_windows_menu_for_nsapp()?;
        help.set_as_help_menu_for_nsapp()?;
    }
    let menu = Menu::with_items(app, &[&app_menu, &file, &edit, &view, &go, &window, &help])?;
    app.manage(MenuItems { update });
    Ok(menu)
}

fn handle(app: &AppHandle, event: MenuEvent) {
    let id = event.id.as_ref();
    if let Some(command) = id.strip_prefix(PAGE) {
        boot::show_main(app);
        let _ = app.emit_to("main", EVENT_MENU, command);
        return;
    }
    match id {
        UPDATE => {
            let app = app.clone();
            tauri::async_runtime::spawn(async move { choose_update(&app).await });
        }
        DOCS => open(app, &format!("{REPO_URL}/tree/main/docs")),
        CHANGELOG => open(app, &format!("{REPO_URL}/blob/main/apps/desktop/CHANGELOG.md")),
        REPORT => open(app, &format!("{REPO_URL}/issues/new")),
        DATA => crate::tray::open_data_dir(app),
        LOG => crate::tray::reveal_server_log(app),
        RESTART => crate::tray::restart_server(app),
        RELOAD => {
            boot::show_main(app);
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.reload();
            }
        }
        _ => {}
    }
}

fn open(app: &AppHandle, url: &str) {
    let _ = app.opener().open_url(url, None::<&str>);
}

/// Check for Updates…, or, once one is found, install it.
async fn choose_update(app: &AppHandle) {
    match app.state::<Updater>().status() {
        UpdateStatus::Available { .. } | UpdateStatus::Failed { .. } => {
            let _ = updater::install(app).await;
        }
        _ => {
            if let Ok(UpdateStatus::Idle { .. }) = updater::check(app).await {
                say_up_to_date(app).await;
            }
        }
    }
}

/// The update item's text and whether it can be chosen.
fn update_line(status: &UpdateStatus) -> (String, bool) {
    match status {
        UpdateStatus::Unsupported | UpdateStatus::Idle { checking: false } => ("Check for Updates…".into(), true),
        UpdateStatus::Idle { checking: true } => ("Checking for Updates…".into(), false),
        UpdateStatus::Available { version, ready: true, .. } => (format!("Restart to Update to Dorks {version}"), true),
        UpdateStatus::Available { version, .. } | UpdateStatus::Failed { version, .. } => (format!("Update to Dorks {version}…"), true),
        UpdateStatus::Downloading { downloaded, total: Some(total), .. } if *total > 0 => {
            (format!("Downloading Update… {}%", downloaded * 100 / total), false)
        }
        UpdateStatus::Downloading { .. } => ("Downloading Update…".into(), false),
        UpdateStatus::Installing { .. } => ("Installing Update…".into(), false),
    }
}

pub fn refresh_update(app: &AppHandle, status: &UpdateStatus) {
    if let Some(item) = app.try_state::<MenuItems>().and_then(|items| items.update.clone()) {
        let (text, enabled) = update_line(status);
        let _ = item.set_text(text);
        let _ = item.set_enabled(enabled);
    }
}

/// After a check asked for from the menu found nothing: say so in the item for a few seconds.
async fn say_up_to_date(app: &AppHandle) {
    let Some(item) = app.try_state::<MenuItems>().and_then(|items| items.update.clone()) else { return };
    let _ = item.set_text("Dorks Is Up to Date");
    let _ = item.set_enabled(false);
    tokio::time::sleep(std::time::Duration::from_secs(4)).await;
    refresh_update(app, &app.state::<Updater>().status());
}

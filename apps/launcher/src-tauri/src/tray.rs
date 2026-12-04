//! Tray icon: the way out of wallpaper mode. A wallpaper has no title bar and cannot be focused, so
//! "Exit wallpaper mode" and "Quit" live in the notification area.

use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{App, AppHandle, Manager, Wry};

use crate::lifecycle;

const TRAY_ID: &str = "main";

/// The menu item whose enabled state follows wallpaper mode.
struct TrayItems {
    exit_wallpaper: MenuItem<Wry>,
}

pub fn build(app: &App) -> tauri::Result<()> {
    let exit_wallpaper = MenuItem::with_id(
        app,
        "exit_wallpaper",
        "Exit wallpaper mode",
        false,
        None::<&str>,
    )?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&exit_wallpaper, &quit])?;
    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("asci_render")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| {
            // The docs do not say on which thread menu events arrive (the sources deliver them
            // from the event loop), and the handlers touch windows: hop to the main thread.
            let action: fn(&AppHandle) = match event.id().as_ref() {
                "exit_wallpaper" => lifecycle::exit_wallpaper_mode,
                "quit" => lifecycle::quit,
                _ => return,
            };
            let handle = app.clone();
            if let Err(e) = app.run_on_main_thread(move || action(&handle)) {
                eprintln!("asci-launcher: tray action dropped: {e}");
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    app.manage(TrayItems { exit_wallpaper });
    Ok(())
}

/// Enables "Exit wallpaper mode" only while the window is a wallpaper.
pub fn sync(app: &AppHandle, attached: bool) {
    if let Some(items) = app.try_state::<TrayItems>() {
        let _ = items.exit_wallpaper.set_enabled(attached);
    }
}

/// Takes the icon out of the notification area (a killed process would leave a ghost behind).
pub fn remove(app: &AppHandle) {
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = tray.set_visible(false);
    }
}

pub fn exists(app: &AppHandle) -> bool {
    app.tray_by_id(TRAY_ID).is_some()
}

/// Whether "Exit wallpaper mode" is currently enabled (selftest).
#[cfg(feature = "spike")]
pub fn exit_item_enabled(app: &AppHandle) -> Option<bool> {
    app.try_state::<TrayItems>()
        .and_then(|i| i.exit_wallpaper.is_enabled().ok())
}

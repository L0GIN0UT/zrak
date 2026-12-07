//! Tray icon: the way out of wallpaper mode. A wallpaper has no title bar and cannot be focused, so
//! "stop the wallpaper" and "quit" live in the notification area. The menu follows the designed
//! one: a caption naming what runs (only while wallpapers run), the launcher's sections (each opens
//! the window right there; a shared program has one window and gets a plain "open"), stop
//! wallpapers (only while they run), quit. The texts follow the language setting.

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Mutex;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Wry};

use crate::lifecycle;
use crate::locale::{self, Text};
use crate::runs::{self, Runs};
use crate::util::lock;

const TRAY_ID: &str = "main";
const OPEN: &str = "open";
const LIBRARY: &str = "open_library";
const CONVERTER: &str = "open_converter";
const SETTINGS: &str = "open_settings";
const STOP: &str = "stop_wallpaper";
const QUIT: &str = "quit";

/// The menu offers the launcher's sections (false in a shared program: it has none).
static SECTIONS: AtomicBool = AtomicBool::new(true);

/// Shows the launcher window on one of its sections.
fn open_section(app: &AppHandle, tab: &str) {
    lifecycle::show_main(app);
    lifecycle::emit_main(app, &serde_json::json!({ "type": "open-tab", "tab": tab }));
}

/// Names shown in the last built menu (empty = no wallpapers).
static LISTED: Mutex<Vec<String>> = Mutex::new(Vec::new());
static LISTED_COUNT: AtomicUsize = AtomicUsize::new(0);

/// The menu entries for the wallpapers that run: `(caption, show stop entry)`. Pure.
fn caption(names: &[String]) -> Option<String> {
    if names.is_empty() {
        None
    } else {
        // In a menu text `&` marks a mnemonic: a literal ampersand is written `&&`.
        let shown: Vec<String> = names.iter().map(|n| n.replace('&', "&&")).collect();
        Some(format!(
            "{}: {}",
            locale::text(Text::TrayCaption),
            shown.join(", ")
        ))
    }
}

fn build_menu(app: &AppHandle, names: &[String]) -> tauri::Result<Menu<Wry>> {
    let menu = Menu::new(app)?;
    if let Some(text) = caption(names) {
        menu.append(&MenuItem::with_id(
            app,
            "caption",
            text,
            false,
            None::<&str>,
        )?)?;
    }
    if SECTIONS.load(Ordering::Relaxed) {
        for (id, text) in [
            (LIBRARY, Text::TrayLibrary),
            (CONVERTER, Text::TrayConverter),
            (SETTINGS, Text::TraySettings),
        ] {
            menu.append(&MenuItem::with_id(
                app,
                id,
                locale::text(text),
                true,
                None::<&str>,
            )?)?;
        }
        menu.append(&PredefinedMenuItem::separator(app)?)?;
    } else {
        menu.append(&MenuItem::with_id(
            app,
            OPEN,
            locale::text(Text::TrayOpen),
            true,
            None::<&str>,
        )?)?;
    }
    if !names.is_empty() {
        menu.append(&MenuItem::with_id(
            app,
            STOP,
            locale::text(Text::TrayStop),
            true,
            None::<&str>,
        )?)?;
    }
    if !names.is_empty() || !SECTIONS.load(Ordering::Relaxed) {
        menu.append(&PredefinedMenuItem::separator(app)?)?;
    }
    menu.append(&MenuItem::with_id(
        app,
        QUIT,
        locale::text(Text::TrayQuit),
        true,
        None::<&str>,
    )?)?;
    Ok(menu)
}

/// `sections`: the menu opens the launcher's sections (the launcher) or only the window (a shared
/// program).
pub fn build(app: &AppHandle, sections: bool) -> tauri::Result<()> {
    SECTIONS.store(sections, Ordering::Relaxed);
    let menu = build_menu(app, &[])?;
    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("Zrak")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::DoubleClick { .. } = event {
                let handle = tray.app_handle().clone();
                let h = handle.clone();
                if let Err(e) = handle.run_on_main_thread(move || lifecycle::show_main(&h)) {
                    eprintln!("asci-launcher: tray action dropped: {e}");
                }
            }
        })
        .on_menu_event(|app, event| {
            // The docs do not say on which thread menu events arrive, and the handlers touch
            // windows: hop to the main thread.
            let action: fn(&AppHandle) = match event.id().as_ref() {
                OPEN => lifecycle::show_main,
                LIBRARY => |app| open_section(app, "library"),
                CONVERTER => |app| open_section(app, "converter"),
                SETTINGS => |app| open_section(app, "settings"),
                // Stopping waits for a start in progress (the operation lock) and the start needs
                // the main thread: stop from a thread of its own, never from the main one.
                STOP => |app| {
                    let app = app.clone();
                    let spawned =
                        std::thread::Builder::new()
                            .name("tray-stop".into())
                            .spawn(move || {
                                runs::stop_all_wallpapers(&app);
                            });
                    if let Err(e) = spawned {
                        eprintln!("asci-launcher: tray stop dropped: {e}");
                    }
                },
                QUIT => lifecycle::quit_requested,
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
    Ok(())
}

/// Rebuilds the menu when the set of running wallpapers changed.
pub fn sync(app: &AppHandle) {
    rebuild(app, false);
}

/// Rebuilds the menu in the current language (the setting changed).
pub fn relocalize(app: &AppHandle) {
    rebuild(app, true);
}

fn rebuild(app: &AppHandle, force: bool) {
    let runs = app.state::<Runs>();
    let mut names: Vec<String> = runs
        .wallpapers()
        .iter()
        .map(|r| runs.display_title(r))
        .collect();
    names.sort();
    names.dedup();
    {
        let mut listed = lock(&LISTED);
        if !force && *listed == names {
            return;
        }
        listed.clone_from(&names);
    }
    LISTED_COUNT.store(names.len(), Ordering::Relaxed);
    let handle = app.clone();
    let result = app.run_on_main_thread(move || {
        if let (Some(tray), Ok(menu)) = (handle.tray_by_id(TRAY_ID), build_menu(&handle, &names)) {
            let _ = tray.set_menu(Some(menu));
        }
    });
    if let Err(e) = result {
        eprintln!("asci-launcher: tray menu not updated: {e}");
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

/// How many distinct wallpaper themes the tray menu lists right now (selftest).
#[cfg(feature = "spike")]
pub fn listed_wallpapers() -> usize {
    LISTED_COUNT.load(Ordering::Relaxed)
}

#[cfg(test)]
mod tests {
    use super::caption;
    use crate::locale::{self, Lang};

    #[test]
    fn the_caption_names_the_running_themes_or_is_absent() {
        locale::set(Lang::En);
        assert_eq!(caption(&[]), None);
        assert_eq!(
            caption(&["Eye".to_owned()]),
            Some("Wallpaper running: Eye".to_owned())
        );
        assert_eq!(
            caption(&["A".to_owned(), "B".to_owned()]),
            Some("Wallpaper running: A, B".to_owned())
        );
    }

    #[test]
    fn an_ampersand_in_a_title_is_escaped_for_the_menu() {
        locale::set(Lang::En);
        assert_eq!(
            caption(&["Tom & Jerry".to_owned()]),
            Some("Wallpaper running: Tom && Jerry".to_owned())
        );
    }
}

//! Zrak launcher, Phase 0 shell spike: a Tauri 2 window that renders the engine and exposes
//! the four OS capabilities the product needs (wallpaper mode, global pointer, system audio level,
//! ffmpeg child process) behind small typed commands.
//!
//! Diagnostics (`--selftest`, measurements, test encodes) are behind the `spike` cargo feature.

mod about;
mod accent;
mod audio;
mod autostart;
mod cli;
mod commands;
#[cfg(feature = "spike")]
mod convert_check;
mod cursors;
mod diag;
mod disk;
mod export;
#[cfg(feature = "spike")]
mod export_spike;
mod ffmpeg;
mod ffmpeg_download;
mod ffmpeg_setup;
mod imagehead;
mod keys;
mod lifecycle;
mod locale;
mod lockscreen;
mod loopback;
mod media;
mod migrate;
mod own;
mod player;
mod pointer;
mod power;
mod quit_signal;
mod report;
mod runs;
mod scheme;
#[cfg(feature = "spike")]
mod selftest;
mod settings;
mod setup;
mod shellwatch;
mod shm;
mod spectrum;
mod startup;
mod stats;
mod sysload;
#[cfg(feature = "spike")]
mod test_encode;
mod tray;
mod updater;
mod util;
mod wallpaper;
mod winproc;

use std::time::Duration;

use tauri::Manager;

use crate::commands::LaunchFlags;
use crate::lifecycle::{Notice, RenderPause};
use crate::runs::Runs;
use crate::settings::{SettingsStore, Switches};
use crate::stats::StatsStore;

/// The theme a `--wallpaper` start runs when `--theme` is absent and no theme was run before.
const DEFAULT_THEME: &str = "eye-photo";

fn fail(code: i32, message: &str) -> ! {
    eprintln!("asci-launcher: {message}");
    std::process::exit(code)
}

/// The key counter for this launch: `--no-keys` builds one that never reads the keyboard.
fn key_counter(cli: &cli::Cli) -> keys::KeyCounter {
    keys::KeyCounter::new(!cli.no_keys)
}

pub fn run() {
    startup::begin();
    // This program's own tail comes first: a shared program (a setup appended to a copy of this
    // exe) runs as a player, and a damaged one says so before anything else starts.
    let timed = std::env::args().any(|a| a == "--duration");
    let found = player::detect().unwrap_or_else(|e| player::fatal(&e, timed));
    let is_player = found.is_some();
    let cli = cli::parse(std::env::args().skip(1)).unwrap_or_else(|e| fail(2, &e));
    if cli.quit_running {
        std::process::exit(quit_signal::run_cli());
    }
    if cli.remove_autostart {
        // The uninstaller: nothing of the start with Windows stays behind.
        std::process::exit(i32::from(autostart::set(false).is_err()));
    }
    let diag = diag::from_cli(&cli);
    #[cfg(feature = "spike")]
    if let Some(out) = &cli.make_player {
        let from = cli
            .make_player_from
            .as_deref()
            .unwrap_or_else(|| fail(2, "--make-player needs --make-player-from"));
        let done = player::temp_path(out, "exe")
            .and_then(|o| player::temp_path(from, "zrak").map(|f| (o, f)))
            .and_then(|(o, f)| player::make(&o, &f));
        match done {
            Ok(()) => std::process::exit(0),
            Err(e) => fail(1, &e),
        }
    }
    #[cfg(feature = "spike")]
    if let Some(out) = &cli.cursor_sheet {
        // Drawn and written before anything of the app starts.
        match player::temp_path(out, "png").and_then(|o| cursors::check::write_sheet(&o)) {
            Ok(()) => std::process::exit(0),
            Err(e) => fail(1, &e),
        }
    }
    #[cfg(feature = "spike")]
    let player_marker = cli
        .player_marker
        .as_deref()
        .map(|p| player::temp_path(p, "json").unwrap_or_else(|e| fail(2, &e)));
    #[cfg(not(feature = "spike"))]
    let player_marker: Option<std::path::PathBuf> = None;
    let ffmpeg = ffmpeg::FfmpegManager::new().unwrap_or_else(|e| fail(1, &e));

    let flags = LaunchFlags {
        selftest: diag.selftest(),
        debug_marker: diag.debug_marker,
        theme: cli.theme.clone(),
    };
    // A player is only a window with one setup in it: no wallpaper or autostart start-up.
    let wallpaper_start = cli.wallpaper && !is_player;
    let autostart = cli.autostart && !is_player;
    let selftest = diag.selftest();
    let cli_theme = cli.theme.clone();
    let duration = cli.duration_secs;

    let context = tauri::generate_context!();
    let builder = tauri::Builder::default()
        .manage(StatsStore::new())
        .manage(Runs::default())
        .manage(Switches::default())
        .manage(RenderPause::default())
        .manage(Notice::default())
        .manage(key_counter(&cli))
        .manage(audio::AudioMeter::new(!cli.no_audio))
        .manage(loopback::Loopback::new(!cli.no_audio))
        .manage(sysload::SysLoad::new(!cli.no_load))
        .manage(ffmpeg)
        .manage(ffmpeg_download::Download::default())
        .manage(media::Library::default())
        .manage(own::OwnState::default())
        .manage(own::SoundClaims::default())
        .manage(setup::SetupState::default())
        .manage(export::ExportState::default())
        .manage(updater::Found::default())
        .manage(flags);
    // The updater plugin is only registered when this build has it AND the config names a key and
    // an endpoint; without them the plugin would refuse to start and nothing needs it.
    #[cfg(feature = "updater")]
    let builder = if updater::configured(context.config()) {
        builder.plugin(tauri_plugin_updater::Builder::new().build())
    } else {
        builder
    };
    let builder = media::install(builder);
    #[cfg(feature = "spike")]
    let builder = builder
        .manage(export_spike::ExportSpike::default())
        .manage(convert_check::CheckState::default());
    #[cfg(feature = "spike")]
    let builder = export_spike::install(builder);
    #[cfg(feature = "spike")]
    let builder = builder.invoke_handler(tauri::generate_handler![
        commands::launch_info,
        commands::bootstrap,
        commands::settings_get,
        commands::settings_save,
        commands::autostart_get,
        commands::autostart_set,
        commands::autostart_fast_get,
        commands::autostart_fast_set,
        commands::accent_report,
        cursors::commands::cursor_sets,
        cursors::commands::cursor_preview,
        cursors::commands::cursor_import,
        cursors::commands::cursor_remove,
        cursors::commands::cursor_settings_set,
        cursors::commands::theme_cursor_set,
        commands::lockscreen_state,
        commands::lockscreen_set,
        commands::lockscreen_restore,
        commands::theme_start_window,
        commands::theme_start_wallpaper,
        commands::theme_stop,
        commands::wallpapers_stop_all,
        commands::close_decision,
        commands::close_ack,
        commands::theme_titles_set,
        commands::window_minimize,
        commands::window_toggle_maximize,
        commands::window_drag,
        commands::window_close,
        player::player_wallpaper,
        player::player_status,
        player::player_fullscreen,
        commands::report_stats,
        commands::report_probe,
        commands::wallpaper_state,
        commands::pointer_sample,
        commands::audio_peak,
        media::convert_pick_source,
        media::convert_pick_output,
        media::convert_release,
        media::convert_reveal,
        media::convert_subscribe_drops,
        media::convert_unsubscribe_drops,
        export::convert_start,
        export::convert_pull,
        export::convert_push,
        export::convert_finish,
        export::convert_cancel,
        media::convert_free_space,
        own::own_list,
        own::own_add,
        own::own_relink,
        own::own_rename,
        own::own_remove,
        own::own_undo_remove,
        own::own_style_set,
        own::own_links_set,
        own::own_open,
        own::sound_claim,
        own::sound_release,
        setup::setup_share_info,
        setup::setup_export,
        setup::setup_import_confirm,
        setup::setup_import_cancel,
        ffmpeg_setup::ffmpeg_detect,
        ffmpeg_setup::ffmpeg_pick_path,
        ffmpeg_download::ffmpeg_download_info,
        ffmpeg_download::ffmpeg_download_start,
        ffmpeg_download::ffmpeg_download_status,
        ffmpeg_download::ffmpeg_download_cancel,
        updater::updater_status,
        updater::updater_check,
        updater::updater_install,
        about::about_info,
        report::state_report,
        convert_check::convcheck_spec,
        convert_check::convcheck_source,
        convert_check::convcheck_output,
        convert_check::convcheck_dump,
        convert_check::convcheck_report,
        commands::ffmpeg_start_test,
        commands::ffmpeg_cancel,
        commands::ffmpeg_status,
        export_spike::espike_spec,
        export_spike::espike_sink_raw,
        export_spike::espike_source,
        export_spike::espike_source_channel,
        export_spike::espike_main_lag_start,
        export_spike::espike_main_lag_stop,
        export_spike::espike_start,
        export_spike::espike_pull,
        export_spike::espike_push,
        export_spike::espike_finish,
        export_spike::espike_cancel,
        export_spike::espike_session_facts,
        export_spike::espike_report,
        export_spike::espike_exit_now,
        export_spike::espike_shm_init,
        export_spike::espike_shm_pull,
        export_spike::espike_shm_push,
        export_spike::espike_shm_sink,
        export_spike::espike_shm_fill,
        export_spike::espike_http_start,
    ]);
    #[cfg(not(feature = "spike"))]
    let builder = builder.invoke_handler(tauri::generate_handler![
        commands::launch_info,
        commands::bootstrap,
        commands::settings_get,
        commands::settings_save,
        commands::autostart_get,
        commands::autostart_set,
        commands::autostart_fast_get,
        commands::autostart_fast_set,
        commands::accent_report,
        cursors::commands::cursor_sets,
        cursors::commands::cursor_preview,
        cursors::commands::cursor_import,
        cursors::commands::cursor_remove,
        cursors::commands::cursor_settings_set,
        cursors::commands::theme_cursor_set,
        commands::lockscreen_state,
        commands::lockscreen_set,
        commands::lockscreen_restore,
        commands::theme_start_window,
        commands::theme_start_wallpaper,
        commands::theme_stop,
        commands::wallpapers_stop_all,
        commands::close_decision,
        commands::close_ack,
        commands::theme_titles_set,
        commands::window_minimize,
        commands::window_toggle_maximize,
        commands::window_drag,
        commands::window_close,
        player::player_wallpaper,
        player::player_status,
        player::player_fullscreen,
        commands::report_stats,
        commands::report_probe,
        commands::wallpaper_state,
        commands::pointer_sample,
        commands::audio_peak,
        media::convert_pick_source,
        media::convert_pick_output,
        media::convert_release,
        media::convert_reveal,
        media::convert_subscribe_drops,
        media::convert_unsubscribe_drops,
        export::convert_start,
        export::convert_pull,
        export::convert_push,
        export::convert_finish,
        export::convert_cancel,
        media::convert_free_space,
        own::own_list,
        own::own_add,
        own::own_relink,
        own::own_rename,
        own::own_remove,
        own::own_undo_remove,
        own::own_style_set,
        own::own_links_set,
        own::own_open,
        own::sound_claim,
        own::sound_release,
        setup::setup_share_info,
        setup::setup_export,
        setup::setup_import_confirm,
        setup::setup_import_cancel,
        ffmpeg_setup::ffmpeg_detect,
        ffmpeg_setup::ffmpeg_pick_path,
        ffmpeg_download::ffmpeg_download_info,
        ffmpeg_download::ffmpeg_download_start,
        ffmpeg_download::ffmpeg_download_status,
        ffmpeg_download::ffmpeg_download_cancel,
        updater::updater_status,
        updater::updater_check,
        updater::updater_install,
        about::about_info,
        report::state_report,
        commands::ffmpeg_cancel,
        commands::ffmpeg_status,
    ]);
    let builder = builder.on_window_event(|window, event| {
        media::on_window_event(window, event);
        lifecycle::on_window_event(window, event);
    });

    let built = builder
        .setup(move |app| {
            let handle = app.handle().clone();
            // First start under the current identifier: bring the old settings folder along.
            if !selftest && !is_player {
                if let Some((old, new)) = app
                    .path()
                    .app_config_dir()
                    .ok()
                    .and_then(|new| migrate::old_dir_for(&new).map(|old| (old, new)))
                {
                    if let Err(e) = migrate::migrate_config(&old, &new) {
                        eprintln!("asci-launcher: could not carry the old settings over: {e}");
                    }
                }
            }
            // The settings file lives in the app config folder; a self-test never touches it.
            let path = if selftest || is_player {
                None
            } else {
                app.path()
                    .app_config_dir()
                    .ok()
                    .map(|d| d.join("settings.json"))
            };
            // A crash can leave `<name>.part` outputs behind; delete the ones this app listed.
            if !selftest && !is_player {
                if let Ok(dir) = app.path().app_config_dir() {
                    export::sweep_stale(&handle, dir.join("export-parts.json"));
                }
            }
            let store = SettingsStore::load(path);
            let mut player_name = None;
            if let Some(found) = found {
                // The player's settings live in memory only (no path): nothing of it reaches the
                // launcher's settings file, and sound and typing analysis stay off until the
                // person at the keyboard switches them on.
                let (state, entry) = player::prepare(found, player_marker)?;
                if let Some(entry) = entry {
                    store.update(|s| s.own.push(entry))?;
                }
                if let Some((id, scheme)) = state.scheme() {
                    store.update(|s| {
                        s.theme_schemes.insert(id, scheme);
                    })?;
                }
                store.update(|s| s.first_run_done = true)?;
                player_name = Some(state.name.clone());
                app.manage(state);
            }
            if selftest {
                // Sound and typing are off by default; the self-test checks that they work.
                let _ = store.update(|s| {
                    s.reactions.audio = true;
                    s.reactions.typing = true;
                    s.first_run_done = true;
                });
            }
            let settings = store.get();
            startup::mark(if autostart {
                "setup (started by Windows)"
            } else {
                "setup"
            });
            // The Windows accent colour: colours left changed by a run that could not put them
            // back are restored now, unless wallpapers are about to show their own again.
            let accent_file = if selftest || is_player {
                None
            } else {
                app.path()
                    .app_config_dir()
                    .ok()
                    .map(|d| d.join("accent-restore.json"))
            };
            let accent_sync = accent::AccentSync::new(accent_file);
            let wallpapers_return = autostart
                && !settings.last_wallpapers.is_empty()
                && (settings.system_accent != settings::SystemAccent::Off
                    || settings.system_selection);
            if accent_sync.pending() && !wallpapers_return {
                accent_sync.restore();
            }
            if wallpapers_return {
                // The colour the wallpaper had last time is shown at once, long before its page
                // has loaded; the page then confirms it (or tells another).
                accent_sync.resume(settings.system_accent, settings.system_selection);
            }
            app.manage(accent_sync);
            // Cursors left changed by a run that could not put them back are restored by the
            // cursor thread as it starts.
            let cursor_dir = if selftest || is_player {
                None
            } else {
                app.path()
                    .app_local_data_dir()
                    .ok()
                    .map(|d| d.join("cursors"))
            };
            app.manage(cursors::sync::CursorSync::new(
                cursor_dir,
                cursors::sync::Config::of(&settings),
            ));
            app.state::<ffmpeg::FfmpegManager>().set_configured(
                settings
                    .ffmpeg_path
                    .as_deref()
                    .map(std::path::PathBuf::from),
            );
            app.state::<Switches>().apply(&settings);
            locale::apply(settings.language.as_deref());
            app.manage(store);
            if !selftest && !is_player {
                ffmpeg_download::sweep(&handle);
            }
            // The window is created hidden (see tauri.conf.json): a wallpaper start never shows
            // the launcher, and a normal start shows it after the first frame so that no blank
            // frame flashes.
            if let (Some(name), Some(window)) = (&player_name, app.get_webview_window("main")) {
                // A resizable window with the system's frame; the page adds a small overlay.
                let _ = window.set_decorations(true);
                let _ = window.set_title(name);
                let _ = window.set_size(tauri::LogicalSize::new(960.0, 540.0));
                let _ = window.center();
            }
            if wallpaper_start || autostart {
                lifecycle::start_hidden();
            } else {
                lifecycle::show_when_ready(handle.clone(), "main".into());
            }
            // A wallpaper has no title bar: without the tray there would be no way out. A player
            // has no tray until the person asks for its wallpaper.
            if is_player {
                // see `player_wallpaper`
            } else if let Err(e) = tray::build(&handle, true) {
                if wallpaper_start {
                    return Err(e.into());
                }
                eprintln!("asci-launcher: no tray icon: {e}");
                if autostart {
                    // Hidden and without a tray the app could not be reached: show the window.
                    lifecycle::show_main(&handle);
                }
            }
            if !selftest && !is_player {
                updater::spawn_startup_check(&handle);
                quit_signal::spawn_listener(handle.clone());
            }
            shellwatch::spawn(handle.clone());
            lifecycle::spawn_monitor(handle.clone());
            diag::start(&handle, diag);
            if wallpaper_start {
                // A failed attach must not leave a hidden window behind: fall back to an ordinary
                // visible window that says why.
                let h = handle.clone();
                let theme = cli_theme
                    .clone()
                    .or(settings.last_theme.clone())
                    .unwrap_or_else(|| DEFAULT_THEME.to_owned());
                let spawned = std::thread::Builder::new()
                    .name("wallpaper-start".into())
                    .spawn(move || {
                        if let Err(e) = runs::start_wallpaper(&h, &theme, 1, &theme) {
                            lifecycle::fall_back_to_window(&h, &e);
                        }
                    });
                if let Err(e) = spawned {
                    lifecycle::fall_back_to_window(&handle, &format!("no thread: {e}"));
                }
            }
            if autostart && !wallpaper_start {
                lifecycle::restore_wallpapers(handle.clone(), settings.last_wallpapers.clone());
            } else if !wallpaper_start
                && !selftest
                && !is_player
                && updater::take_resume_marker(&handle)
            {
                // An update restarted the app while wallpapers were running: bring them back.
                lifecycle::restore_wallpapers(handle.clone(), settings.last_wallpapers.clone());
            }
            if let Some(secs) = duration {
                let h = handle.clone();
                let spawned =
                    std::thread::Builder::new()
                        .name("duration".into())
                        .spawn(move || {
                            std::thread::sleep(Duration::from_secs(secs));
                            h.exit(0);
                        });
                if let Err(e) = spawned {
                    eprintln!("asci-launcher: --duration ignored, no thread: {e}");
                }
            }
            Ok(())
        })
        .build(context);
    match built {
        Ok(app) => app.run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                player::cleanup(app);
                export::cleanup(app);
                #[cfg(feature = "spike")]
                export_spike::cleanup(app);
            }
            lifecycle::on_run_event(app, &event);
        }),
        Err(e) => fail(1, &format!("could not start: {e}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn counter_for(args: &[&str]) -> keys::KeyCounter {
        let cli = cli::parse(args.iter().map(|a| (*a).to_string())).unwrap_or_default();
        key_counter(&cli)
    }

    #[test]
    fn no_keys_flag_builds_a_counter_that_never_polls() {
        let off = counter_for(&["--no-keys"]);
        assert!(!off.enabled());
        off.touch();
        assert!(!off.is_polling());
        assert!(counter_for(&[]).enabled());
    }
}

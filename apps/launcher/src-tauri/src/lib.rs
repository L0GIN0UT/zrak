//! asci_render launcher, Phase 0 shell spike: a Tauri 2 window that renders the engine and exposes
//! the four OS capabilities the product needs (wallpaper mode, global pointer, system audio level,
//! ffmpeg child process) behind small typed commands.
//!
//! Diagnostics (`--selftest`, measurements, test encodes) are behind the `spike` cargo feature.

mod audio;
mod cli;
mod commands;
mod diag;
mod ffmpeg;
mod keys;
mod lifecycle;
mod pointer;
#[cfg(feature = "spike")]
mod selftest;
mod shellwatch;
mod stats;
#[cfg(feature = "spike")]
mod test_encode;
mod tray;
mod util;
mod wallpaper;
mod winproc;

use std::time::Duration;

use crate::commands::LaunchFlags;
use crate::lifecycle::{Notice, RenderPause};
use crate::stats::StatsStore;
use crate::wallpaper::WallpaperState;

fn fail(code: i32, message: &str) -> ! {
    eprintln!("asci-launcher: {message}");
    std::process::exit(code)
}

/// The key counter for this launch: `--no-keys` builds one that never reads the keyboard.
fn key_counter(cli: &cli::Cli) -> keys::KeyCounter {
    keys::KeyCounter::new(!cli.no_keys)
}

pub fn run() {
    let cli = cli::parse(std::env::args().skip(1)).unwrap_or_else(|e| fail(2, &e));
    let diag = diag::from_cli(&cli);
    let ffmpeg = ffmpeg::FfmpegManager::new().unwrap_or_else(|e| fail(1, &e));

    let flags = LaunchFlags {
        wallpaper: cli.wallpaper,
        selftest: diag.selftest(),
        debug_marker: diag.debug_marker,
        theme: cli.theme.clone(),
    };
    let wallpaper_start = cli.wallpaper;
    let duration = cli.duration_secs;

    let builder = tauri::Builder::default()
        .manage(StatsStore::new())
        .manage(WallpaperState::default())
        .manage(RenderPause::default())
        .manage(Notice::default())
        .manage(key_counter(&cli))
        .manage(audio::AudioMeter::new())
        .manage(ffmpeg)
        .manage(flags);
    #[cfg(feature = "spike")]
    let builder = builder.invoke_handler(tauri::generate_handler![
        commands::launch_info,
        commands::report_stats,
        commands::report_probe,
        commands::wallpaper_attach,
        commands::wallpaper_detach,
        commands::wallpaper_state,
        commands::pointer_sample,
        commands::audio_peak,
        commands::ffmpeg_start_test,
        commands::ffmpeg_cancel,
        commands::ffmpeg_status,
    ]);
    #[cfg(not(feature = "spike"))]
    let builder = builder.invoke_handler(tauri::generate_handler![
        commands::launch_info,
        commands::report_stats,
        commands::report_probe,
        commands::wallpaper_attach,
        commands::wallpaper_detach,
        commands::wallpaper_state,
        commands::pointer_sample,
        commands::audio_peak,
        commands::ffmpeg_cancel,
        commands::ffmpeg_status,
    ]);

    let built = builder
        .setup(move |app| {
            let handle = app.handle().clone();
            // The window is created hidden (see tauri.conf.json): a wallpaper start must never
            // show a normal window first, and a normal start shows it after the first frame so
            // that no blank frame flashes.
            if !wallpaper_start {
                lifecycle::show_when_ready(handle.clone());
            }
            // A wallpaper has no title bar: without the tray there would be no way out.
            if let Err(e) = tray::build(app) {
                if wallpaper_start {
                    return Err(e.into());
                }
                eprintln!("asci-launcher: no tray icon: {e}");
            }
            shellwatch::spawn(handle.clone());
            lifecycle::spawn_monitor(handle.clone());
            diag::start(&handle, diag);
            if wallpaper_start {
                // A failed attach must not leave a hidden window behind: fall back to an ordinary
                // visible window that says why.
                let h = handle.clone();
                let spawned = std::thread::Builder::new()
                    .name("wallpaper-start".into())
                    .spawn(move || {
                        if let Err(e) = lifecycle::attach_when_ready(&h) {
                            lifecycle::fall_back_to_window(&h, &e);
                        }
                    });
                if let Err(e) = spawned {
                    lifecycle::fall_back_to_window(&handle, &format!("no thread: {e}"));
                }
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
        .build(tauri::generate_context!());
    match built {
        Ok(app) => app.run(|app, event| lifecycle::on_run_event(app, &event)),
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

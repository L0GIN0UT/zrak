//! The diagnostics and measurement surface of the Phase 0 spike: `--selftest`, `--spawn-and-hang`,
//! `--stats-file`, `--debug-marker`. It exists only in builds with the `spike` cargo feature; a
//! release build rejects these flags up front.

use crate::cli::Cli;

#[cfg(feature = "spike")]
mod enabled {
    use super::Cli;
    use std::path::PathBuf;
    use std::time::Duration;
    use tauri::{AppHandle, Manager};

    use crate::commands::{hwnd_from, main_hwnd};
    use crate::fail;
    use crate::lifecycle::RenderPause;
    use crate::runs::Runs;
    use crate::stats::{write_json_atomic, StatsStore};
    use crate::wallpaper;
    use crate::{cli, selftest, util};

    pub struct Diag {
        selftest: Option<PathBuf>,
        hang: Option<PathBuf>,
        stats: Option<PathBuf>,
        export_spike: Option<(PathBuf, PathBuf)>,
        convert_check: Option<(PathBuf, PathBuf)>,
        pub debug_marker: bool,
    }

    impl Diag {
        pub fn selftest(&self) -> bool {
            self.selftest.is_some()
        }
    }

    /// Validates every output path (temp folder, `.json`); exits with code 2 when one is bad.
    pub fn from_cli(cli: &Cli) -> Diag {
        let validated = |p: &Option<PathBuf>| {
            p.as_deref()
                .map(|p| cli::validate_output_path(p).unwrap_or_else(|e| fail(2, &e)))
        };
        let export_spike = match (
            validated(&cli.export_spike),
            validated(&cli.export_spike_spec),
        ) {
            (Some(r), Some(s)) => Some((r, s)),
            (None, None) => None,
            _ => fail(2, "--export-spike and --export-spike-spec go together"),
        };
        let convert_check = match (
            validated(&cli.convert_check),
            validated(&cli.convert_check_spec),
        ) {
            (Some(r), Some(s)) => Some((r, s)),
            (None, None) => None,
            _ => fail(2, "--convert-check and --convert-check-spec go together"),
        };
        Diag {
            convert_check,
            export_spike,
            selftest: validated(&cli.selftest),
            hang: validated(&cli.spawn_and_hang),
            stats: validated(&cli.stats_file),
            debug_marker: cli.debug_marker,
        }
    }

    /// Writes aggregate numbers twice a second for the measurement script.
    fn spawn_stats_writer(app: AppHandle, path: PathBuf) {
        std::thread::spawn(move || loop {
            std::thread::sleep(Duration::from_millis(500));
            let store = app.state::<StatsStore>();
            // The window measured is the first wallpaper if one runs, else the launcher.
            let wall = app.state::<Runs>().wallpapers().into_iter().next();
            let window = match &wall {
                Some(run) => app
                    .get_webview_window(&run.label)
                    .and_then(|w| w.hwnd().ok())
                    .and_then(|h| {
                        let layout = wallpaper::current_layout(&run.wp);
                        wallpaper::inspect(h, layout.is_some(), layout).ok()
                    }),
                None => main_hwnd(&app)
                    .ok()
                    .and_then(|raw| wallpaper::inspect(hwnd_from(raw), false, None).ok()),
            };
            let label = wall.as_ref().map_or("main", |r| r.label.as_str());
            let value = serde_json::json!({
                "epochMs": util::epoch_ms(),
                "page": store.latest_for(label).map(|s| s.report),
                "coldStartMs": store.cold_start_ms(),
                "window": window,
                "renderPaused": app.state::<RenderPause>().get(),
            });
            let _ = write_json_atomic(&path, &value);
        });
    }

    pub fn start(app: &AppHandle, diag: Diag) {
        if let Some(path) = diag.stats {
            spawn_stats_writer(app.clone(), path);
        }
        if let Some(path) = diag.selftest {
            selftest::spawn(app.clone(), path);
        }
        if let Some((result, spec)) = diag.export_spike {
            if let Err(e) = crate::export_spike::start(app, result, spec) {
                fail(1, &e);
            }
        }
        if let Some((result, spec)) = diag.convert_check {
            if let Err(e) = crate::convert_check::start(app, result, spec) {
                fail(1, &e);
            }
        }
        if let Some(path) = diag.hang {
            selftest::spawn_and_hang(app.clone(), path);
        }
    }
}

#[cfg(feature = "spike")]
pub use enabled::{from_cli, start};

#[cfg(not(feature = "spike"))]
mod disabled {
    use super::Cli;
    use crate::fail;
    use tauri::AppHandle;

    pub struct Diag {
        pub debug_marker: bool,
    }

    impl Diag {
        pub fn selftest(&self) -> bool {
            false
        }
    }

    /// Release builds refuse the diagnostic flags instead of silently ignoring them.
    pub fn from_cli(cli: &Cli) -> Diag {
        if cli.selftest.is_some()
            || cli.spawn_and_hang.is_some()
            || cli.stats_file.is_some()
            || cli.export_spike.is_some()
            || cli.export_spike_spec.is_some()
            || cli.convert_check.is_some()
            || cli.convert_check_spec.is_some()
            || cli.make_player.is_some()
            || cli.make_player_from.is_some()
            || cli.player_marker.is_some()
            || cli.cursor_sheet.is_some()
            || cli.debug_marker
        {
            fail(
                2,
                "--selftest, --spawn-and-hang, --stats-file, --cursor-sheet and --debug-marker need a build with \
                 the `spike` feature (pnpm build:app:spike)",
            );
        }
        Diag {
            debug_marker: false,
        }
    }

    pub fn start(_app: &AppHandle, _diag: Diag) {}
}

#[cfg(not(feature = "spike"))]
pub use disabled::{from_cli, start};

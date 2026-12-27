//! Unattended verification: `Zrak --selftest <json>` drives every capability, writes a
//! report of aggregate numbers and exits 0 (all ok) or 1. No input is synthesised, no sound is
//! played, and no positions over time are recorded.

use serde_json::{json, Value};
use std::path::PathBuf;
use std::thread::sleep;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

use crate::audio::AudioMeter;
use crate::commands::{hwnd_from, input_sample};
use crate::ffmpeg::FfmpegManager;
use crate::keys::{self, KeyCounter};
use crate::loopback::Loopback;
use crate::runs::{self, Runs};
use crate::settings::Switches;
use crate::stats::{write_json_atomic, StatsStore, Stored};
use crate::sysload::{self, SysLoad};
use crate::test_encode::TestEncodeSpec;
use crate::util::CmdResult;
use crate::wallpaper;
use crate::{audio, lifecycle, pointer, shellwatch, tray, winproc};

/// The theme the self-test runs in its own windows (registered in every build).
const THEME: &str = "eye-photo";

fn ms(n: u64) -> Duration {
    Duration::from_millis(n)
}

fn stats(app: &AppHandle) -> Option<Stored> {
    app.state::<StatsStore>().latest()
}

fn stats_of(app: &AppHandle, label: &str) -> Option<Stored> {
    app.state::<StatsStore>().latest_for(label)
}

fn frames_of(app: &AppHandle, label: &str) -> u64 {
    stats_of(app, label).map_or(0, |s| s.report.frames)
}

/// Waits for a report satisfying `pred`, up to `timeout`.
fn wait_for(app: &AppHandle, timeout: Duration, pred: impl Fn(&Stored) -> bool) -> Option<Stored> {
    let end = Instant::now() + timeout;
    while Instant::now() < end {
        if let Some(s) = stats(app) {
            if pred(&s) {
                return Some(s);
            }
        }
        sleep(ms(25));
    }
    None
}

fn stats_json(s: &Stored) -> Value {
    let r = &s.report;
    json!({
        "fps": round1(r.fps), "low1Fps": round1(r.low1), "avgFrameMs": round2(r.avg_ms),
        "worstFrameMs": round2(r.worst_ms), "windowMs": r.window_ms, "visibility": r.visibility,
        "paused": r.paused,
    })
}

fn round1(x: f64) -> f64 {
    (x * 10.0).round() / 10.0
}

fn round2(x: f64) -> f64 {
    (x * 100.0).round() / 100.0
}

fn window_mode(app: &AppHandle) -> Value {
    let store = app.state::<StatsStore>();
    let Some(first) = wait_for(app, Duration::from_secs(20), |s| s.report.frames > 0) else {
        // The page reports why it failed to start through the probe; show that instead.
        let reason = store.probe().and_then(|p| p.errors.first().cloned());
        return json!({ "ok": false, "error": reason.map_or_else(
            || "the page never reported a frame within 20 s".to_owned(),
            |r| format!("the page failed to start: {r}")) });
    };
    let f0 = first.report.frames;
    sleep(Duration::from_secs(3));
    let Some(last) = stats(app) else {
        return json!({ "ok": false, "error": "stats disappeared" });
    };
    let frames = last.report.frames.saturating_sub(f0);
    let mut v = stats_json(&last);
    v["ok"] = json!(last.report.fps >= 55.0 && frames > 0);
    v["framesIn3s"] = json!(frames);
    v["grid"] = json!([last.report.cols, last.report.rows]);
    v["canvasPx"] = json!([last.report.canvas_width, last.report.canvas_height]);
    v["devicePixelRatio"] = json!(last.report.device_pixel_ratio);
    v["gpu"] = json!(last.report.gpu);
    v["coldStartToFirstFrameMs"] = json!(store.cold_start_ms().map(f64::round));
    v["webview2"] = json!(tauri::webview_version().ok());
    v
}

/// Minimises the app's own window: the page must stop drawing, and draw again after restore.
fn pause_resume(app: &AppHandle) -> Value {
    let Some(window) = app.get_webview_window("main") else {
        return json!({ "ok": false, "error": "no main window" });
    };
    let frames = || stats(app).map_or(0, |s| s.report.frames);
    let loopback = app.state::<Loopback>();
    // While the page draws and asks for samples the capture thread runs (iff audio is enabled).
    let capture_started = wait_for_flag(Duration::from_secs(2), || {
        loopback.is_running() == loopback.enabled()
    });
    let a0 = frames();
    sleep(ms(600));
    let running_frames = frames().saturating_sub(a0);
    if let Err(e) = window.minimize() {
        return json!({ "ok": false, "error": format!("minimize: {e}") });
    }
    let paused = wait_for(app, Duration::from_secs(4), |s| s.report.paused).is_some();
    let p0 = frames();
    sleep(ms(1500));
    let frames_while_paused = frames().saturating_sub(p0);
    // The page stops asking for samples while paused, so the key poller must have stopped too.
    let keys = app.state::<KeyCounter>();
    let poller_stopped = !keys.is_polling();
    let capture_stopped = !loopback.is_running();
    let restored = window.unminimize().is_ok();
    let resumed = wait_for(app, Duration::from_secs(5), |s| {
        !s.report.paused && s.report.frames > p0 + 10
    })
    .is_some();
    let capture_restarted = wait_for_flag(Duration::from_secs(2), || {
        loopback.is_running() == loopback.enabled()
    });
    json!({
        "ok": running_frames > 10 && paused && frames_while_paused <= 1 && restored && resumed
            && poller_stopped && capture_started && capture_stopped && capture_restarted,
        "keyPollerStoppedWhilePaused": poller_stopped,
        "audioCaptureRunsWhileDrawing": capture_started,
        "audioCaptureStoppedWhilePaused": capture_stopped,
        "audioCaptureRestartedAfterRestore": capture_restarted,
        "framesWhileRunning600ms": running_frames, "pausedReported": paused,
        "framesWhileMinimised1500ms": frames_while_paused, "resumedAfterRestore": resumed,
    })
}

fn pointer_samples() -> Value {
    let mut ok_count = 0u32;
    let mut inside = 0u32;
    let mut positions = std::collections::HashSet::new();
    let (mut l, mut r, mut m) = (false, false, false);
    let mut last_error = None;
    for _ in 0..20 {
        match pointer::sample(None) {
            Ok(s) => {
                ok_count += 1;
                inside += u32::from(s.in_virtual_screen);
                positions.insert((s.x, s.y));
                l |= s.left;
                r |= s.right;
                m |= s.middle;
            }
            Err(e) => last_error = Some(e),
        }
        sleep(ms(50));
    }
    let [vx, vy, vw, vh] = pointer::virtual_screen();
    json!({
        "ok": ok_count == 20 && inside == 20,
        "samples": 20, "succeeded": ok_count, "insideVirtualScreen": inside,
        "virtualScreen": { "left": vx, "top": vy, "width": vw, "height": vh },
        "distinctPositions": positions.len(),
        "buttonSeenDown": { "left": l, "right": r, "middle": m },
        "error": last_error,
    })
}

/// Proves the audio and typing plumbing without touching the user's input: the combined sample is
/// well-typed (level in 0..=1, press count an unsigned integer, button roles present), the counter
/// never goes backwards, the poller runs exactly when keys are enabled, and one poll is cheap.
/// Nothing is synthesised and no key press is inspected; the count itself is not asserted on.
fn input_plumbing(app: &AppHandle) -> Value {
    let keys = app.state::<KeyCounter>();
    let meter = app.state::<AudioMeter>();
    let loopback = app.state::<Loopback>();
    let sysload = app.state::<SysLoad>();
    let switches = app.state::<Switches>();
    let sample = match input_sample(None, &keys, &meter, &loopback, &sysload, &switches) {
        Ok(s) => serde_json::to_value(&s).unwrap_or(Value::Null),
        Err(e) => return json!({ "ok": false, "error": e }),
    };
    let level = sample["audioPeak"].as_f64();
    let typed = sample["keyPresses"].is_u64();
    let roles = sample["primary"].is_boolean() && sample["secondary"].is_boolean();
    let c0 = keys.presses();
    let started = wait_for_flag(Duration::from_millis(500), || {
        keys.touch();
        keys.is_polling() == keys.enabled()
    });
    sleep(ms(300));
    let monotonic = keys.presses() >= c0;
    // With `--no-keys` the keyboard is not read at all, not even to time a poll.
    let cost_us = keys
        .enabled()
        .then(|| keys::poll_cost(300).as_secs_f64() * 1e6);
    let ok =
        level.is_some_and(|l| (0.0..=1.0).contains(&l)) && typed && roles && started && monotonic;
    json!({
        "ok": ok, "audioPeakInRange": level.is_some_and(|l| (0.0..=1.0).contains(&l)),
        "keyPressesIsUnsigned": typed, "primarySecondaryPresent": roles,
        "keysEnabled": keys.enabled(), "pollerStateMatchesEnabled": started,
        "counterMonotonic": monotonic,
        "pollCostMicros": cost_us.map_or(json!("skipped"), |c| json!(round1(c))),
        "estimatedCpuPercentOfOneCoreAt50Hz": cost_us.map_or(json!("skipped"), |c| json!(round2(c / 200.0))),
    })
}

fn wait_for_flag(timeout: Duration, mut pred: impl FnMut() -> bool) -> bool {
    let end = Instant::now() + timeout;
    while Instant::now() < end {
        if pred() {
            return true;
        }
        sleep(ms(10));
    }
    false
}

/// A theme in its own (resizable) window: it draws, and closing it leaves nothing behind.
fn theme_window(app: &AppHandle) -> Value {
    let snapshot = match runs::start_window(app, THEME, "selftest") {
        Ok(s) => s,
        Err(e) => return json!({ "ok": false, "error": e }),
    };
    let label = app
        .state::<Runs>()
        .window_of(THEME)
        .map(|r| r.label.clone());
    let Some(label) = label else {
        return json!({ "ok": false, "error": "the run is not registered" });
    };
    let drew = wait_for_flag(Duration::from_secs(15), || frames_of(app, &label) > 5);
    let f0 = frames_of(app, &label);
    sleep(ms(800));
    let still_drawing = frames_of(app, &label) > f0;
    let listed = snapshot.runs.iter().any(|r| r.theme_id == THEME);
    let after = runs::stop_theme(app, THEME);
    let gone = wait_for_flag(Duration::from_secs(3), || {
        app.get_webview_window(&label).is_none()
    });
    json!({
        "ok": drew && still_drawing && listed && gone && after.runs.is_empty(),
        "drew": drew, "stillDrawing": still_drawing, "listedInSnapshot": listed,
        "windowClosedOnStop": gone, "snapshotEmptyAfter": after.runs.is_empty(),
    })
}

fn wallpaper_mode(app: &AppHandle) -> (Value, Value) {
    let before = wallpaper::desktop_layout_snapshot();
    // The wallpaper is a separate theme window attached behind the desktop icons; the launcher
    // window itself is never attached.
    if let Err(e) = runs::start_wallpaper(app, THEME, 1, "selftest") {
        let err = json!({ "ok": false, "error": e });
        return (err.clone(), json!({ "ok": false, "error": "not attached" }));
    }
    let Some(run) = app.state::<Runs>().wallpapers().into_iter().next() else {
        let err = json!({ "ok": false, "error": "the run is not registered" });
        return (err.clone(), err);
    };
    let label = run.label.clone();
    let raw = app
        .get_webview_window(&label)
        .and_then(|w| w.hwnd().ok())
        .map_or(0, |h| h.0 as isize);
    if raw == 0 {
        let err = json!({ "ok": false, "error": "no native window" });
        return (err.clone(), err);
    }
    let layout = wallpaper::current_layout(&run.wp);
    let info = wallpaper::inspect(hwnd_from(raw), true, layout);
    let Ok(info) = info else {
        let err = json!({ "ok": false, "error": "inspect failed" });
        return (err.clone(), err);
    };
    sleep(ms(800));
    let f0 = frames_of(app, &label);
    // Pointer sampling while the wallpaper window is attached to the desktop (never focused).
    let mut pointer_report = pointer_samples();
    sleep(ms(2200));
    let mid = wallpaper::inspect(hwnd_from(raw), true, layout).ok();
    let frames = frames_of(app, &label).saturating_sub(f0);
    let tray_lists_it = tray_wait(1);
    // A maximised window of the user covers the desktop: the page then pauses by design, so frames
    // cannot be counted. Attach and detach are still verified; the frame checks are skipped.
    let covered = info.desktop_covered || mid.as_ref().is_some_and(|m| m.desktop_covered);

    // Explorer restart: the message reaches the watcher (a no-op while the parent is alive), and
    // the forced path re-attaches with the original styles and keeps drawing.
    let hits = shellwatch::handled_count();
    let delivered = shellwatch::simulate_taskbar_created();
    sleep(ms(300));
    let message_handled = delivered && shellwatch::handled_count() == hits + 1;
    lifecycle::recover(app, true);
    sleep(ms(500));
    // Recovery may have recreated the window under a new label.
    let now = app.state::<Runs>().wallpapers().into_iter().next();
    let label2 = now.as_ref().map(|r| r.label.clone());
    let raw2 = label2
        .as_ref()
        .and_then(|l| app.get_webview_window(l))
        .and_then(|w| w.hwnd().ok())
        .map_or(0, |h| h.0 as isize);
    let re = (raw2 != 0)
        .then(|| wallpaper::inspect(hwnd_from(raw2), true, layout).ok())
        .flatten();
    let g0 = label2.as_ref().map_or(0, |l| frames_of(app, l));
    sleep(ms(500));
    let g1 = label2.as_ref().map_or(0, |l| frames_of(app, l));
    let reattach_ok = message_handled
        && (covered || g1 > g0)
        && re.as_ref().is_some_and(|m| {
            m.attached || (!m.top_level && m.visible && m.sized_to_monitor && !m.focused)
        });

    let last = label2.as_ref().and_then(|l| stats_of(app, l));
    let after = runs::stop_all_wallpapers(app);
    let window_closed = label2.as_ref().is_some_and(|l| {
        wait_for_flag(Duration::from_secs(3), || {
            app.get_webview_window(l).is_none()
        })
    });
    let tray_cleared = tray_wait(0);

    let in_desktop_chain = info
        .parent_chain
        .iter()
        .any(|c| c == "WorkerW" || c == "Progman");
    let attach_ok = info.attached
        && !info.top_level
        && in_desktop_chain
        && info.visible
        && info.sized_to_monitor
        && (covered || frames > 0)
        && mid
            .as_ref()
            .is_some_and(|m| m.visible && m.sized_to_monitor && !m.focused);
    let detach_ok = after.runs.is_empty() && window_closed;
    let tray_ok = tray::exists(app) && tray_lists_it && tray_cleared;
    pointer_report["whileAttachedAndUnfocused"] = json!(mid.as_ref().is_some_and(|m| !m.focused));
    let wallpaper_report = json!({
        "ok": attach_ok && detach_ok && reattach_ok && tray_ok,
        "skippedFrames": if covered { json!("desktop covered") } else { Value::Null },
        "tray": { "ok": tray_ok, "exists": tray::exists(app),
                  "listsRunningWallpaper": tray_lists_it, "clearedAfterStop": tray_cleared },
        "shellRestart": { "ok": reattach_ok, "messageHandled": message_handled,
                          "afterForcedReattach": re, "framesAfter500ms": g1.saturating_sub(g0) },
        "attach": { "ok": attach_ok, "info": info, "afterTwoSeconds": mid,
                    "framesWhileAttached": frames, "stats": last.as_ref().map(stats_json) },
        "detach": { "ok": detach_ok, "runsAfterStop": after.runs.len(), "windowClosed": window_closed },
        "progmanChildrenBefore": before,
    });
    (wallpaper_report, pointer_report)
}

/// Puts a wallpaper on every monitor in turn and reads back where its window really is: the
/// rectangle must be the monitor's, and the client area and the webview must fill it. The numbers
/// come from the same code as the state report the user can copy. Also shows, per monitor, whether
/// the cover rule says a window hides it (and which rule).
fn placement_check(app: &AppHandle) -> Value {
    let mut rows = Vec::new();
    let mut all_ok = true;
    for m in wallpaper::monitors() {
        if let Err(e) = runs::start_wallpaper(app, THEME, m.index, "selftest") {
            all_ok = false;
            rows.push(json!({ "monitor": m.index, "ok": false, "error": e }));
            continue;
        }
        sleep(ms(1200));
        let report = crate::report::collect(app);
        let facts = report
            .wallpapers
            .iter()
            .find(|w| w.monitor == Some(m.index));
        let size = [m.rect[2] - m.rect[0], m.rect[3] - m.rect[1]];
        let ok = facts.is_some_and(|w| {
            w.window_rect == Some(m.rect)
                && w.client_size == Some(size)
                && w.webview_bounds
                    .is_none_or(|b| [b[2] - b[0], b[3] - b[1]] == size)
        });
        all_ok &= ok;
        rows.push(json!({
            "monitor": m.index, "ok": ok, "monitorRect": m.rect, "monitorSize": size,
            "windowRect": facts.and_then(|w| w.window_rect),
            "clientSize": facts.and_then(|w| w.client_size),
            "webviewBounds": facts.and_then(|w| w.webview_bounds),
            "placementCalls": facts.and_then(|w| w.placement_attempts),
            "canvasPx": facts.and_then(|w| w.canvas_px),
            "devicePixelRatio": facts.and_then(|w| w.device_pixel_ratio),
            "windowDpiAwareness": facts.map(|w| w.window_dpi_awareness),
            "parentDpiAwareness": facts.map(|w| w.parent_dpi_awareness),
            "coveredBy": wallpaper::query_covered(m.rect).map(wallpaper::HiddenBy::as_str),
            "report": crate::report::render(&report),
        }));
        let _ = runs::stop_all_wallpapers(app);
        sleep(ms(300));
    }
    json!({
        "ok": all_ok && !rows.is_empty(), "monitors": rows,
        "processDpiAwareness": crate::report::collect(app).process_dpi_awareness,
    })
}

/// Waits until the tray menu lists `n` wallpaper themes.
fn tray_wait(n: usize) -> bool {
    wait_for_flag(Duration::from_secs(3), || tray::listed_wallpapers() == n)
}

fn audio_samples(app: &AppHandle) -> Value {
    // With `--no-audio` the meter must not look at the device at all and read a level of 0.
    let meter = app.state::<AudioMeter>();
    if !meter.enabled() {
        let zero = (0..5).all(|_| meter.level() == 0.0);
        return json!({ "ok": zero, "disabled": true, "levelIsZero": zero });
    }
    let mut ok_count = 0u32;
    let (mut min, mut max) = (f32::MAX, 0f32);
    let mut last_error = None;
    for _ in 0..20 {
        match audio::peak() {
            Ok(p) => {
                ok_count += 1;
                min = min.min(p);
                max = max.max(p);
            }
            Err(e) => last_error = Some(e),
        }
        sleep(ms(50));
    }
    json!({
        "ok": ok_count == 20, "reads": 20, "succeeded": ok_count,
        "minPeak": if ok_count > 0 { json!(min) } else { Value::Null }, "maxPeak": max,
        "error": last_error,
    })
}

/// Proves the spectrum plumbing without sound: the capture thread runs while samples are requested,
/// the band vector (when a device exists) has 32 finite values in 0..=1, and with `--no-audio` the
/// thread never exists and no bands are offered. Plays nothing, opens no capture endpoint.
fn audio_loopback(app: &AppHandle) -> Value {
    let lb = app.state::<Loopback>();
    if !lb.enabled() {
        lb.touch();
        sleep(ms(400));
        let ok = !lb.is_running() && lb.bands().is_none();
        return json!({ "ok": ok, "disabled": true, "threadRunning": lb.is_running(),
                       "bandsAbsent": lb.bands().is_none() });
    }
    let has_device = audio::peak().is_ok();
    let started = wait_for_flag(Duration::from_secs(2), || {
        lb.touch();
        lb.is_running()
    });
    let bands = {
        let mut got = None;
        wait_for_flag(Duration::from_secs(4), || {
            lb.touch();
            got = lb.bands();
            got.is_some()
        });
        got
    };
    let valid = bands.as_ref().map(|b| {
        let levels: Vec<f32> = b.iter().map(|&v| f32::from(v) / 255.0).collect();
        levels.len() == crate::spectrum::BANDS
            && levels
                .iter()
                .all(|v| v.is_finite() && (0.0..=1.0).contains(v))
    });
    let ok = started
        && if has_device {
            valid == Some(true)
        } else {
            bands.is_none()
        };
    json!({
        "ok": ok, "disabled": false, "threadStarted": started, "outputDevicePresent": has_device,
        "bandCount": bands.as_ref().map(|b| b.len()), "bandsValid": valid,
    })
}

fn wait_exit(app: &AppHandle, id: u32, timeout: Duration) -> Option<crate::ffmpeg::JobStatus> {
    let ff = app.state::<FfmpegManager>();
    let end = Instant::now() + timeout;
    while Instant::now() < end {
        if let Ok(s) = ff.status(id) {
            if !s.running {
                return Some(s);
            }
        }
        sleep(ms(5));
    }
    ff.status(id).ok()
}

fn ffmpeg_cancel_test(app: &AppHandle) -> Value {
    let ff = app.state::<FfmpegManager>();
    // 20 s of 1080p30 paced at real time, so it is certainly still running when cancelled.
    let spec = TestEncodeSpec {
        width: 1920,
        height: 1080,
        fps: 30,
        seconds: 20,
        realtime: true,
    };
    let id = match ff.start(&spec.args()) {
        Ok(id) => id,
        Err(e) => return json!({ "ok": false, "error": e }),
    };
    sleep(Duration::from_secs(1));
    let running = ff.status(id).ok();
    if let Err(e) = ff.cancel(id) {
        return json!({ "ok": false, "error": e });
    }
    let end = wait_exit(app, id, Duration::from_secs(3));
    let (Some(running), Some(end)) = (running, end) else {
        return json!({ "ok": false, "error": "no status" });
    };
    sleep(ms(100));
    let gone = !winproc::pid_alive(end.pid);
    let ok = running.running
        && running.progress.blocks > 0
        && !end.running
        && end.cancelled
        && gone
        && end.cancel_to_exit_ms.is_some_and(|t| t < 2000);
    json!({
        "ok": ok, "pid": end.pid,
        "progressBlocksBeforeCancel": running.progress.blocks,
        "framesBeforeCancel": running.progress.frame,
        "wasRunningAtCancel": running.running,
        "cancelToExitMs": end.cancel_to_exit_ms, "exitCode": end.exit.and_then(|e| e.code),
        "pidGone": gone,
    })
}

fn ffmpeg_full_test(app: &AppHandle) -> Value {
    let ff = app.state::<FfmpegManager>();
    let spec = TestEncodeSpec {
        width: 1920,
        height: 1080,
        fps: 30,
        seconds: 5,
        realtime: false,
    };
    let id = match ff.start(&spec.args()) {
        Ok(id) => id,
        Err(e) => return json!({ "ok": false, "error": e }),
    };
    let Some(end) = wait_exit(app, id, Duration::from_secs(60)) else {
        return json!({ "ok": false, "error": "no status" });
    };
    let elapsed_s = end.exit.map_or(0.0, |e| e.at_ms as f64 / 1000.0);
    let ok = !end.running
        && end.progress.finished
        && end.exit.and_then(|e| e.code) == Some(0)
        && end.progress.frame == 150;
    json!({
        "ok": ok, "frames": end.progress.frame, "progressBlocks": end.progress.blocks,
        "reportedSpeed": end.progress.speed, "wallClockMs": end.exit.map(|e| e.at_ms),
        "wallClockSpeed": if elapsed_s > 0.0 { json!(round1(5.0 / elapsed_s)) } else { Value::Null },
        "exitCode": end.exit.and_then(|e| e.code), "stderrTail": end.stderr_tail,
    })
}

fn ipc_probe(app: &AppHandle) -> Value {
    let store = app.state::<StatsStore>();
    let end = Instant::now() + Duration::from_secs(8);
    while Instant::now() < end {
        if let Some(p) = store.probe() {
            let ok = p.pointer
                && p.audio
                && p.wallpaper
                && p.ffmpeg_unknown_job_rejected
                && p.library_themes >= 1;
            return json!({ "ok": ok, "probe": p, "libraryListsAtLeastOneTheme": p.library_themes >= 1 });
        }
        sleep(ms(50));
    }
    json!({ "ok": false, "error": "the page never reported its IPC probe" })
}

/// Proves the machine-load plumbing: two raw samples a second apart are finite and within 0..1,
/// the smoothed value of the background sampler appears and stays in range, the sampler runs
/// exactly when load is enabled, and one sample is cheap. Notes whether GPU counters exist.
/// Reads only system-wide totals; nothing per process.
fn sys_load(app: &AppHandle) -> Value {
    let meter = app.state::<SysLoad>();
    if !meter.enabled() {
        // `--no-load`: the sampler must never start.
        meter.touch();
        return json!({ "ok": !meter.is_running() && meter.level().is_none(), "enabled": false });
    }
    let mut s = sysload::Sampler::new();
    let gpu_available = s.gpu_available();
    sleep(ms(1000));
    let first = s.sample();
    sleep(ms(1000));
    let started = Instant::now();
    let second = s.sample();
    let cost = started.elapsed();
    let in_range = |v: Option<f32>| v.is_some_and(|x| x.is_finite() && (0.0..=1.0).contains(&x));
    let cpu_ok = in_range(first.cpu) && in_range(second.cpu);
    let gpu_ok = !gpu_available
        || [first.gpu, second.gpu]
            .iter()
            .flatten()
            .all(|v| (0.0..=1.0).contains(v));
    // The background sampler: first value after about a second.
    let appeared = wait_for_flag(Duration::from_millis(3500), || {
        meter.touch();
        meter.level().is_some()
    });
    let level = meter.level();
    let level_ok = appeared && in_range(level);
    let running = meter.is_running();
    let ok = cpu_ok && gpu_ok && level_ok && running;
    json!({
        "ok": ok, "enabled": true,
        "cpuFirst": first.cpu, "cpuSecond": second.cpu,
        "gpuCountersAvailable": gpu_available, "gpuFirst": first.gpu, "gpuSecond": second.gpu,
        "smoothedLevel": level, "gpuInSmoothedLevel": meter.gpu_seen(), "samplerRunning": running,
        "sampleCostMicros": round1(cost.as_secs_f64() * 1e6),
        "estimatedCpuPercentOfOneCoreAt1Hz": round2(cost.as_secs_f64() * 100.0),
    })
}

/// Every cursor file of every set is written to the temp folder and loaded by Windows; none
/// becomes a system cursor.
fn cursor_files() -> Value {
    let dir = std::env::temp_dir().join(format!("zrak-selftest-cursors-{}", std::process::id()));
    let loaded = crate::cursors::check::load_every_file(&dir, &[32, 48, 256]);
    let _ = std::fs::remove_dir_all(&dir);
    match loaded {
        Ok(n) => json!({ "ok": true, "filesLoaded": n }),
        Err(e) => json!({ "ok": false, "error": e }),
    }
}

fn run_all(app: &AppHandle) -> Value {
    let started = Instant::now();
    let window = window_mode(app);
    let pause = pause_resume(app);
    let theme_win = theme_window(app);
    let (wallpaper, pointer) = wallpaper_mode(app);
    let placement = placement_check(app);
    let audio = audio_samples(app);
    let spectrum = audio_loopback(app);
    let input = input_plumbing(app);
    let load = sys_load(app);
    let cancel = ffmpeg_cancel_test(app);
    let full = ffmpeg_full_test(app);
    let ipc = ipc_probe(app);
    let cursors = cursor_files();
    let ff_ok = cancel["ok"] == json!(true) && full["ok"] == json!(true);
    let ok = [
        &window, &pause, &theme_win, &wallpaper, &placement, &pointer, &audio, &spectrum, &input,
        &load, &ipc, &cursors,
    ]
    .iter()
    .all(|v| v["ok"] == json!(true))
        && ff_ok;
    json!({
        "ok": ok,
        "totalSeconds": round1(started.elapsed().as_secs_f64()),
        "windowMode": window, "renderPause": pause, "themeWindow": theme_win, "wallpaperMode": wallpaper, "placement": placement, "pointer": pointer,
        "audioMeter": audio, "audioSpectrum": spectrum, "inputPlumbing": input, "sysLoad": load, "ffmpeg": { "ok": ff_ok, "cancel": cancel, "fullEncode": full },
        "ipcProbe": ipc, "cursorFiles": cursors,
    })
}

/// Starts the selftest on its own thread and exits the app with 0/1 when done.
pub fn spawn(app: AppHandle, out: PathBuf) {
    std::thread::spawn(move || {
        let report = run_all(&app);
        let ok = report["ok"] == json!(true);
        let written: CmdResult<()> = write_json_atomic(&out, &report);
        let code = i32::from(!(ok && written.is_ok()));
        app.exit(code);
    });
}

/// `--spawn-and-hang`: starts a long ffmpeg inside the app, records both PIDs, then keeps running.
pub fn spawn_and_hang(app: AppHandle, out: PathBuf) {
    std::thread::spawn(move || {
        let ff = app.state::<FfmpegManager>();
        let spec = TestEncodeSpec {
            width: 1280,
            height: 720,
            fps: 30,
            seconds: 3600,
            realtime: true,
        };
        let result = ff.start(&spec.args()).and_then(|id| ff.status(id));
        let report = match result {
            Ok(s) => json!({ "ok": true, "appPid": std::process::id(), "ffmpegPid": s.pid }),
            Err(e) => json!({ "ok": false, "error": e }),
        };
        let _ = write_json_atomic(&out, &report);
    });
}

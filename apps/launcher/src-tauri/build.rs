fn main() {
    // Every app command must be listed here: only listed commands can be granted to a webview
    // through `capabilities/*.json` (permission `allow-<command-with-dashes>`).
    let manifest = tauri_build::AppManifest::new().commands(&[
        "launch_info",
        "report_stats",
        "report_probe",
        "wallpaper_attach",
        "wallpaper_detach",
        "wallpaper_state",
        "pointer_sample",
        "audio_peak",
        "ffmpeg_start_test",
        "ffmpeg_cancel",
        "ffmpeg_status",
    ]);
    if let Err(err) = tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
    {
        eprintln!("tauri-build failed: {err:#}");
        std::process::exit(1);
    }
}

//! Fetching ffmpeg with the user's consent (the converter's "Download ffmpeg" button).
//!
//! One pinned build, nothing else is ever requested: a versioned release asset of an official
//! Windows build linked from ffmpeg.org's download page. Rust does the work (the page only starts it,
//! polls the progress and can cancel): HTTPS only, a size cap, the archive goes to a `.part` file in
//! the app's data folder, its SHA-256 must match the value pinned below BEFORE anything is
//! unpacked, only `ffmpeg.exe` and `ffprobe.exe` are taken out (written under fixed names, so no
//! archive entry can choose a path), and the result is accepted only if both programs print their
//! version. A failure or a cancel leaves no file behind.
//!
//! Licence note: this build (`essentials`) is GPL v3, because the converter encodes MP4 with libx264,
//! which an LGPL-only build does not contain. Zrak does not redistribute it: the user's machine
//! downloads it from the host named below.

use serde::Serialize;
use std::io::{BufReader, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU8, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Manager};

use crate::ffmpeg::FfmpegManager;
use crate::ffmpeg_setup::validate_candidate;
use crate::media::err;
use crate::settings::SettingsStore;
use crate::util::{lock, CmdResult};

/// The pinned archive: gyan.dev's "essentials" build, 9.1, as published on the project's GitHub
/// release (a versioned URL: the asset does not change once published).
pub const URL: &str =
    "https://github.com/GyanD/codexffmpeg/releases/download/9.1/ffmpeg-9.1-essentials_build.zip";
/// SHA-256 of that archive, computed from a real download on 2026-12-06 (and equal to the digest
/// GitHub lists for the asset).
pub const SHA256: &str = "b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd";
pub const VERSION: &str = "9.1";
pub const ARCHIVE_BYTES: u64 = 119_467_219;
/// Both programs unpacked (110.6 MB + 110.4 MB), for the "how much disk" line.
pub const UNPACKED_BYTES: u64 = 221_000_000;
const HOST: &str = "github.com";
/// Hard cap on what is read from the network (the archive is 114 MiB).
const MAX_ARCHIVE: u64 = 128 * 1024 * 1024;
/// Hard cap per unpacked program (they are about 105 MiB).
const MAX_ENTRY: u64 = 192 * 1024 * 1024;

const PART: &str = "ffmpeg-download.part";
const PROGRAMS: [&str; 2] = ["ffmpeg.exe", "ffprobe.exe"];

pub const PHASE_IDLE: u8 = 0;
pub const PHASE_DOWNLOADING: u8 = 1;
pub const PHASE_VERIFYING: u8 = 2;
pub const PHASE_UNPACKING: u8 = 3;
pub const PHASE_CHECKING: u8 = 4;
pub const PHASE_DONE: u8 = 5;
pub const PHASE_FAILED: u8 = 6;

/// What to fetch and how much to trust it. Production values come from [`Spec::pinned`]; tests point
/// it at a loopback server.
pub struct Spec<'a> {
    pub url: &'a str,
    pub sha256: &'a str,
    pub max_archive: u64,
    pub max_entry: u64,
    pub https_only: bool,
}

impl Spec<'static> {
    pub fn pinned() -> Self {
        Self {
            url: URL,
            sha256: SHA256,
            max_archive: MAX_ARCHIVE,
            max_entry: MAX_ENTRY,
            https_only: true,
        }
    }
}

/// Why a download did not produce ffmpeg. The code is what the page translates.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Failure {
    Cancelled,
    Network,
    TooBig,
    HashMismatch,
    BadArchive,
    Disk,
    NotFfmpeg,
}

impl Failure {
    pub fn code(self) -> &'static str {
        match self {
            Self::Cancelled => "cancelled",
            Self::Network => "network",
            Self::TooBig => "too-big",
            Self::HashMismatch => "hash",
            Self::BadArchive => "archive",
            Self::Disk => "disk",
            Self::NotFfmpeg => "not-ffmpeg",
        }
    }
}

/// Live numbers of the running download, read by the page's polling.
#[derive(Default)]
pub struct Progress {
    pub phase: AtomicU8,
    pub downloaded: AtomicU64,
    pub total: AtomicU64,
    pub cancel: AtomicBool,
}

impl Progress {
    fn reset(&self) {
        self.phase.store(PHASE_IDLE, Ordering::SeqCst);
        self.downloaded.store(0, Ordering::SeqCst);
        self.total.store(0, Ordering::SeqCst);
        self.cancel.store(false, Ordering::SeqCst);
    }

    fn set_phase(&self, phase: u8) {
        self.phase.store(phase, Ordering::SeqCst);
    }

    fn cancelled(&self) -> bool {
        self.cancel.load(Ordering::SeqCst)
    }
}

fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    bytes.iter().fold(String::with_capacity(64), |mut s, b| {
        let _ = write!(s, "{b:02x}");
        s
    })
}

/// Which program an archive entry is, or `None` when it is not one of the two wanted files. Only
/// `<anything>/bin/ffmpeg.exe` and `<anything>/bin/ffprobe.exe` count, and only when the path
/// consists of plain names (no `..`, no root, no drive). Pure.
pub fn wanted_entry(path: &Path) -> Option<&'static str> {
    let parts: Vec<&std::ffi::OsStr> = path
        .components()
        .map(|c| match c {
            Component::Normal(n) => Some(n),
            _ => None,
        })
        .collect::<Option<_>>()?;
    let [.., bin, file] = parts.as_slice() else {
        return None;
    };
    if !bin.to_string_lossy().eq_ignore_ascii_case("bin") {
        return None;
    }
    let file = file.to_string_lossy();
    PROGRAMS.into_iter().find(|p| file.eq_ignore_ascii_case(p))
}

fn agent(spec: &Spec) -> ureq::Agent {
    use ureq::tls::{RootCerts, TlsConfig, TlsProvider};
    let config = ureq::Agent::config_builder()
        .https_only(spec.https_only)
        .max_redirects(5)
        .user_agent("Zrak")
        .timeout_connect(Some(Duration::from_secs(20)))
        .timeout_per_read(Some(Duration::from_secs(30)))
        .tls_config(
            TlsConfig::builder()
                .provider(TlsProvider::NativeTls)
                .root_certs(RootCerts::PlatformVerifier)
                .build(),
        )
        .build();
    ureq::Agent::new_with_config(config)
}

/// Downloads into `part` and returns the SHA-256 of what was written.
fn fetch(spec: &Spec, part: &Path, progress: &Progress) -> Result<String, Failure> {
    use sha2::{Digest, Sha256};
    let response = agent(spec)
        .get(spec.url)
        .call()
        .map_err(|_| Failure::Network)?;
    let announced = response.body().content_length();
    if announced.is_some_and(|n| n > spec.max_archive) {
        return Err(Failure::TooBig);
    }
    progress
        .total
        .store(announced.unwrap_or(0), Ordering::SeqCst);
    let mut reader = response.into_body().into_reader();
    let mut file = std::fs::File::create(part).map_err(|_| Failure::Disk)?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 64 * 1024];
    let mut received: u64 = 0;
    loop {
        if progress.cancelled() {
            return Err(Failure::Cancelled);
        }
        let n = reader.read(&mut buf).map_err(|_| Failure::Network)?;
        if n == 0 {
            break;
        }
        received += n as u64;
        if received > spec.max_archive {
            return Err(Failure::TooBig);
        }
        hasher.update(&buf[..n]);
        file.write_all(&buf[..n]).map_err(|_| Failure::Disk)?;
        progress.downloaded.store(received, Ordering::SeqCst);
    }
    if announced.is_some_and(|n| n != received) {
        return Err(Failure::Network);
    }
    file.sync_all().map_err(|_| Failure::Disk)?;
    Ok(hex(&hasher.finalize()))
}

/// Copies at most `limit` bytes; more than that is an error (a bomb), a cancel stops early.
fn copy_limited(
    from: &mut impl Read,
    to: &mut impl Write,
    limit: u64,
    progress: &Progress,
) -> Result<(), Failure> {
    let mut buf = vec![0u8; 64 * 1024];
    let mut total: u64 = 0;
    loop {
        if progress.cancelled() {
            return Err(Failure::Cancelled);
        }
        let n = from.read(&mut buf).map_err(|_| Failure::BadArchive)?;
        if n == 0 {
            return Ok(());
        }
        total += n as u64;
        if total > limit {
            return Err(Failure::BadArchive);
        }
        to.write_all(&buf[..n]).map_err(|_| Failure::Disk)?;
    }
}

fn staged(dir: &Path, name: &str) -> PathBuf {
    dir.join(format!("{name}.new"))
}

/// Takes the two programs out of the archive into `<name>.new` files, then renames both into place.
fn unpack(spec: &Spec, part: &Path, dir: &Path, progress: &Progress) -> Result<(), Failure> {
    let file = std::fs::File::open(part).map_err(|_| Failure::Disk)?;
    let mut archive =
        zip::ZipArchive::new(BufReader::new(file)).map_err(|_| Failure::BadArchive)?;
    let mut found = [false; 2];
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|_| Failure::BadArchive)?;
        if entry.is_dir() {
            continue;
        }
        let Some(path) = entry.enclosed_name() else {
            continue;
        };
        let Some(name) = wanted_entry(&path) else {
            continue;
        };
        let mut out = std::fs::File::create(staged(dir, name)).map_err(|_| Failure::Disk)?;
        copy_limited(&mut entry, &mut out, spec.max_entry, progress)?;
        out.sync_all().map_err(|_| Failure::Disk)?;
        if let Some(slot) = PROGRAMS.iter().position(|p| *p == name) {
            found[slot] = true;
        }
    }
    if !found.iter().all(|f| *f) {
        return Err(Failure::BadArchive);
    }
    for name in PROGRAMS {
        std::fs::rename(staged(dir, name), dir.join(name)).map_err(|_| Failure::Disk)?;
    }
    Ok(())
}

/// Removes the temporary files of a download (the `.part` and the `.new` programs).
pub fn clean_temporaries(dir: &Path) {
    let _ = std::fs::remove_file(dir.join(PART));
    for name in PROGRAMS {
        let _ = std::fs::remove_file(staged(dir, name));
    }
}

/// The whole transfer: download, verify, unpack. On success `dir` holds `ffmpeg.exe` and
/// `ffprobe.exe`; on any failure it holds no temporary file and no half-written program.
pub fn download_and_unpack(spec: &Spec, dir: &Path, progress: &Progress) -> Result<(), Failure> {
    std::fs::create_dir_all(dir).map_err(|_| Failure::Disk)?;
    clean_temporaries(dir);
    let part = dir.join(PART);
    progress.set_phase(PHASE_DOWNLOADING);
    let result = (|| {
        let digest = fetch(spec, &part, progress)?;
        progress.set_phase(PHASE_VERIFYING);
        if !digest.eq_ignore_ascii_case(spec.sha256) {
            return Err(Failure::HashMismatch);
        }
        progress.set_phase(PHASE_UNPACKING);
        unpack(spec, &part, dir, progress)
    })();
    clean_temporaries(dir);
    result
}

// ---- commands -----------------------------------------------------------------------------------

/// The one running download (if any) and how the last one ended.
#[derive(Default)]
pub struct Download {
    progress: Arc<Progress>,
    running: Arc<AtomicBool>,
    failure: Arc<Mutex<Option<&'static str>>>,
}

/// What the consent line before the click needs.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadInfo {
    pub host: &'static str,
    pub version: &'static str,
    pub bytes: u64,
    pub unpacked_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadStatus {
    /// `idle`, `downloading`, `verifying`, `unpacking`, `checking`, `done` or `failed`.
    pub phase: &'static str,
    pub downloaded: u64,
    /// 0 when the host did not announce a size.
    pub total: u64,
    /// Set when `phase` is `failed`: `cancelled`, `network`, `too-big`, `hash`, `archive`, `disk`
    /// or `not-ffmpeg`.
    pub error: Option<&'static str>,
}

fn phase_name(phase: u8) -> &'static str {
    match phase {
        PHASE_DOWNLOADING => "downloading",
        PHASE_VERIFYING => "verifying",
        PHASE_UNPACKING => "unpacking",
        PHASE_CHECKING => "checking",
        PHASE_DONE => "done",
        PHASE_FAILED => "failed",
        _ => "idle",
    }
}

/// Where the programs live: inside the app's data folder, which "delete app data" removes.
fn install_dir(app: &AppHandle) -> CmdResult<PathBuf> {
    app.path()
        .app_config_dir()
        .map(|d| d.join("ffmpeg"))
        .map_err(|e| err("disk", e))
}

/// Start-up housekeeping: a crash can leave a `.part` behind.
pub fn sweep(app: &AppHandle) {
    if let Ok(dir) = install_dir(app) {
        clean_temporaries(&dir);
    }
}

#[tauri::command]
pub fn ffmpeg_download_info() -> DownloadInfo {
    DownloadInfo {
        host: HOST,
        version: VERSION,
        bytes: ARCHIVE_BYTES,
        unpacked_bytes: UNPACKED_BYTES,
    }
}

#[tauri::command]
pub fn ffmpeg_download_status(state: tauri::State<'_, Download>) -> DownloadStatus {
    let phase = state.progress.phase.load(Ordering::SeqCst);
    DownloadStatus {
        phase: phase_name(phase),
        downloaded: state.progress.downloaded.load(Ordering::SeqCst),
        total: state.progress.total.load(Ordering::SeqCst),
        error: if phase == PHASE_FAILED {
            *lock(&state.failure)
        } else {
            None
        },
    }
}

#[tauri::command]
pub fn ffmpeg_download_cancel(state: tauri::State<'_, Download>) {
    state.progress.cancel.store(true, Ordering::SeqCst);
}

/// Starts the transfer in the background; the page polls `ffmpeg_download_status`.
#[tauri::command]
pub fn ffmpeg_download_start(app: AppHandle, state: tauri::State<'_, Download>) -> CmdResult<()> {
    if state.running.swap(true, Ordering::SeqCst) {
        return Err(err("busy", "a download is already running"));
    }
    let dir = match install_dir(&app) {
        Ok(d) => d,
        Err(e) => {
            state.running.store(false, Ordering::SeqCst);
            return Err(e);
        }
    };
    state.progress.reset();
    *lock(&state.failure) = None;
    let progress = Arc::clone(&state.progress);
    let running = Arc::clone(&state.running);
    let failure = Arc::clone(&state.failure);
    let spawned = std::thread::Builder::new()
        .name("ffmpeg-download".into())
        .spawn(move || {
            let outcome = run(&app, &dir, &progress);
            match outcome {
                Ok(()) => progress.set_phase(PHASE_DONE),
                Err(f) => {
                    *lock(&failure) = Some(f.code());
                    progress.set_phase(PHASE_FAILED);
                }
            }
            running.store(false, Ordering::SeqCst);
        });
    if let Err(e) = spawned {
        state.running.store(false, Ordering::SeqCst);
        return Err(err("internal", e));
    }
    Ok(())
}

/// Download, then accept the result only if both programs start; remember the path.
fn run(app: &AppHandle, dir: &Path, progress: &Progress) -> Result<(), Failure> {
    download_and_unpack(&Spec::pinned(), dir, progress)?;
    progress.set_phase(PHASE_CHECKING);
    let exe = dir.join("ffmpeg.exe");
    let manager = app.state::<FfmpegManager>();
    if validate_candidate(&manager, &exe).is_err() {
        remove_installed(dir);
        return Err(Failure::NotFfmpeg);
    }
    let text = exe.to_string_lossy().into_owned();
    let store = app.state::<SettingsStore>();
    if store
        .update(|s| s.ffmpeg_path = Some(text.clone()))
        .is_err()
    {
        remove_installed(dir);
        return Err(Failure::Disk);
    }
    manager.set_configured(Some(exe));
    Ok(())
}

fn remove_installed(dir: &Path) {
    for name in PROGRAMS {
        let _ = std::fs::remove_file(dir.join(name));
    }
}

#[cfg(test)]
#[allow(clippy::expect_used)] // a failed set-up step should fail the test loudly
mod tests {
    use super::*;
    use sha2::{Digest, Sha256};
    use std::net::TcpListener;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "zrak-ffdl-{tag}-{}-{}",
            std::process::id(),
            crate::util::epoch_ms()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("temp dir");
        dir
    }

    fn sha(bytes: &[u8]) -> String {
        hex(&Sha256::digest(bytes))
    }

    /// A zip with the two programs plus decoys, including names that try to leave the folder.
    fn fixture_zip() -> Vec<u8> {
        let mut buf = Vec::new();
        {
            let mut w = zip::ZipWriter::new(std::io::Cursor::new(&mut buf));
            let opts = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Stored);
            for (name, body) in [
                ("pkg/bin/ffmpeg.exe", &b"fake ffmpeg"[..]),
                ("pkg/bin/ffprobe.exe", b"fake ffprobe"),
                ("pkg/bin/ffplay.exe", b"not wanted"),
                ("pkg/README.txt", b"readme"),
                ("../evil/bin/ffmpeg.exe", b"traversal"),
                ("..\\..\\bin\\ffprobe.exe", b"traversal 2"),
            ] {
                w.start_file(name, opts).expect("start");
                w.write_all(body).expect("write");
            }
            w.finish().expect("finish");
        }
        buf
    }

    /// One-shot loopback HTTP server. `delay`: pause between 8 KiB chunks.
    fn serve(body: Vec<u8>, delay: Option<Duration>, announce: Option<u64>) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let port = listener.local_addr().expect("addr").port();
        std::thread::spawn(move || {
            let Ok((mut stream, _)) = listener.accept() else {
                return;
            };
            let mut request = [0u8; 2048];
            let _ = stream.read(&mut request);
            let len = announce.unwrap_or(body.len() as u64);
            let head =
                format!("HTTP/1.1 200 OK\r\nContent-Length: {len}\r\nConnection: close\r\n\r\n");
            if stream.write_all(head.as_bytes()).is_err() {
                return;
            }
            for chunk in body.chunks(8192) {
                if stream.write_all(chunk).is_err() {
                    return;
                }
                if let Some(d) = delay {
                    std::thread::sleep(d);
                }
            }
        });
        format!("http://127.0.0.1:{port}/ffmpeg.zip")
    }

    fn spec<'a>(url: &'a str, hash: &'a str) -> Spec<'a> {
        Spec {
            url,
            sha256: hash,
            max_archive: 1 << 20,
            max_entry: 1 << 20,
            https_only: false,
        }
    }

    fn assert_empty(dir: &Path) {
        let left: Vec<_> = std::fs::read_dir(dir)
            .expect("read dir")
            .filter_map(Result::ok)
            .map(|e| e.file_name())
            .collect();
        assert!(left.is_empty(), "left behind: {left:?}");
    }

    #[test]
    fn the_pinned_values_are_well_formed() {
        assert!(URL.starts_with("https://"));
        assert!(URL.contains(HOST));
        assert_eq!(SHA256.len(), 64);
        assert!(SHA256.bytes().all(|b| b.is_ascii_hexdigit()));
        const { assert!(ARCHIVE_BYTES < MAX_ARCHIVE) };
        let pinned = Spec::pinned();
        assert!(pinned.https_only);
    }

    #[test]
    fn only_the_two_programs_in_a_bin_folder_are_wanted() {
        let want = |p: &str| wanted_entry(Path::new(p));
        assert_eq!(
            want("ffmpeg-9.1-essentials_build/bin/ffmpeg.exe"),
            Some("ffmpeg.exe")
        );
        assert_eq!(want("a/BIN/FFPROBE.EXE"), Some("ffprobe.exe"));
        assert_eq!(want("bin/ffmpeg.exe"), Some("ffmpeg.exe"));
        assert_eq!(want("a/bin/ffplay.exe"), None);
        assert_eq!(want("a/ffmpeg.exe"), None);
        assert_eq!(want("ffmpeg.exe"), None);
        assert_eq!(want("a/bin/ffmpeg.exe.bak"), None);
        // Traversal, roots and drives never match.
        assert_eq!(want("../bin/ffmpeg.exe"), None);
        assert_eq!(want("a/../bin/ffmpeg.exe"), None);
        assert_eq!(want("/bin/ffmpeg.exe"), None);
        assert_eq!(want(r"C:\bin\ffmpeg.exe"), None);
    }

    #[test]
    fn a_good_archive_is_verified_and_only_the_two_programs_land_in_the_folder() {
        let zip = fixture_zip();
        let url = serve(zip.clone(), None, None);
        let dir = temp_dir("ok");
        let progress = Progress::default();
        let result = download_and_unpack(&spec(&url, &sha(&zip)), &dir, &progress);
        assert_eq!(result, Ok(()));
        let mut names: Vec<String> = std::fs::read_dir(&dir)
            .expect("read dir")
            .filter_map(Result::ok)
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        assert_eq!(names, ["ffmpeg.exe", "ffprobe.exe"]);
        assert_eq!(
            std::fs::read(dir.join("ffmpeg.exe")).expect("ffmpeg"),
            b"fake ffmpeg"
        );
        assert_eq!(
            std::fs::read(dir.join("ffprobe.exe")).expect("ffprobe"),
            b"fake ffprobe"
        );
        assert!(!dir.parent().expect("parent").join("evil").exists());
        assert_eq!(progress.downloaded.load(Ordering::SeqCst), zip.len() as u64);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_hash_mismatch_unpacks_nothing_and_leaves_nothing() {
        let zip = fixture_zip();
        let url = serve(zip, None, None);
        let dir = temp_dir("hash");
        let wrong = "0".repeat(64);
        let result = download_and_unpack(&spec(&url, &wrong), &dir, &Progress::default());
        assert_eq!(result, Err(Failure::HashMismatch));
        assert_empty(&dir);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_cancel_in_the_middle_leaves_nothing() {
        let body = vec![7u8; 600_000];
        let url = serve(body.clone(), Some(Duration::from_millis(15)), None);
        let dir = temp_dir("cancel");
        let progress = Arc::new(Progress::default());
        let watcher = Arc::clone(&progress);
        std::thread::spawn(move || {
            while watcher.downloaded.load(Ordering::SeqCst) == 0 {
                std::thread::sleep(Duration::from_millis(5));
            }
            watcher.cancel.store(true, Ordering::SeqCst);
        });
        let result = download_and_unpack(&spec(&url, &sha(&body)), &dir, &progress);
        assert_eq!(result, Err(Failure::Cancelled));
        assert!(progress.downloaded.load(Ordering::SeqCst) < body.len() as u64);
        assert_empty(&dir);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_body_over_the_cap_is_refused_whether_or_not_it_was_announced() {
        let body = vec![1u8; (1 << 20) + 4096];
        let dir = temp_dir("cap");
        let announced = serve(body.clone(), None, None);
        assert_eq!(
            download_and_unpack(&spec(&announced, &sha(&body)), &dir, &Progress::default()),
            Err(Failure::TooBig)
        );
        assert_empty(&dir);
        // The host claims a small size and sends more: stopped at the cap just the same.
        let liar = serve(body.clone(), None, Some(10));
        let result = download_and_unpack(&spec(&liar, &sha(&body)), &dir, &Progress::default());
        assert!(result.is_err());
        assert_empty(&dir);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_connection_that_dies_early_or_never_opens_leaves_nothing() {
        let dir = temp_dir("net");
        let body = vec![3u8; 100_000];
        let cut = serve(body.clone(), None, Some(200_000));
        let result = download_and_unpack(&spec(&cut, &sha(&body)), &dir, &Progress::default());
        assert_eq!(result, Err(Failure::Network));
        assert_empty(&dir);
        let closed = {
            let l = TcpListener::bind("127.0.0.1:0").expect("bind");
            let port = l.local_addr().expect("addr").port();
            format!("http://127.0.0.1:{port}/x.zip")
        };
        let result = download_and_unpack(&spec(&closed, &sha(&body)), &dir, &Progress::default());
        assert_eq!(result, Err(Failure::Network));
        assert_empty(&dir);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn plain_http_is_refused_in_the_pinned_configuration() {
        let zip = fixture_zip();
        let url = serve(zip.clone(), None, None);
        let dir = temp_dir("https");
        let hash = sha(&zip);
        let mut s = spec(&url, &hash);
        s.https_only = true;
        assert_eq!(
            download_and_unpack(&s, &dir, &Progress::default()),
            Err(Failure::Network)
        );
        assert_empty(&dir);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_archive_without_both_programs_or_with_a_bomb_is_refused_and_clean() {
        let dir = temp_dir("arch");
        // Only ffmpeg.exe.
        let mut buf = Vec::new();
        {
            let mut w = zip::ZipWriter::new(std::io::Cursor::new(&mut buf));
            let opts = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Stored);
            w.start_file("p/bin/ffmpeg.exe", opts).expect("start");
            w.write_all(&vec![9u8; 5000]).expect("write");
            w.finish().expect("finish");
        }
        let url = serve(buf.clone(), None, None);
        assert_eq!(
            download_and_unpack(&spec(&url, &sha(&buf)), &dir, &Progress::default()),
            Err(Failure::BadArchive)
        );
        assert_empty(&dir);
        // An entry larger than the per-program cap.
        let url = serve(buf.clone(), None, None);
        let hash = sha(&buf);
        let mut s = spec(&url, &hash);
        s.max_entry = 1000;
        assert_eq!(
            download_and_unpack(&s, &dir, &Progress::default()),
            Err(Failure::BadArchive)
        );
        assert_empty(&dir);
        // Not a zip at all (hash matches, content is junk).
        let junk = vec![0u8; 3000];
        let url = serve(junk.clone(), None, None);
        assert_eq!(
            download_and_unpack(&spec(&url, &sha(&junk)), &dir, &Progress::default()),
            Err(Failure::BadArchive)
        );
        assert_empty(&dir);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_failed_second_attempt_does_not_touch_an_existing_install() {
        let dir = temp_dir("keep");
        std::fs::write(dir.join("ffmpeg.exe"), b"old").expect("old");
        std::fs::write(dir.join("ffprobe.exe"), b"old").expect("old");
        let zip = fixture_zip();
        let url = serve(zip, None, None);
        let result = download_and_unpack(&spec(&url, &"1".repeat(64)), &dir, &Progress::default());
        assert_eq!(result, Err(Failure::HashMismatch));
        assert_eq!(std::fs::read(dir.join("ffmpeg.exe")).expect("kept"), b"old");
        assert!(!dir.join(PART).exists());
        let _ = std::fs::remove_dir_all(&dir);
    }
}

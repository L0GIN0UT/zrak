//! The cursors follow the running wallpaper: applied while one runs and the setting is on, put
//! back when the last one stops, when the app quits and when the Windows session ends. All cursor
//! calls and file writes happen on a thread of their own. A marker file exists while ours are
//! shown, naming the process that applied them, so that a run which could not restore them is made
//! up for at the next start, and a second copy of the app leaves a living one's cursors alone.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, sync_channel, Receiver, RecvTimeoutError, Sender, SyncSender};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use super::imported;
use super::raster::Rgb;
use super::sets::{art, Role, Set};
use super::win;
use crate::settings::Settings;
use crate::util::{lock, CmdResult};

/// The tint while no wallpaper colour is known.
pub const DEFAULT_TINT: Rgb = [0xc8, 0x1e, 0x3c];
const MARKER: &str = "applied.marker";
const CACHE: &str = "cache";
/// The imported sets live here, next to the cache.
const IMPORTED: &str = "imported";
/// Windows sends several messages for one change; they are answered once.
const SETTLE: Duration = Duration::from_millis(500);

/// What the settings say about cursors.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Config {
    pub enabled: bool,
    pub set: String,
    /// Per theme overrides (theme id to set id).
    pub themes: BTreeMap<String, String>,
}

impl Config {
    pub fn of(s: &Settings) -> Self {
        Self {
            enabled: s.cursors.enabled,
            set: s.cursors.set.clone(),
            themes: s.theme_cursors.clone(),
        }
    }

    /// The set for a wallpaper of `theme`: its override when that names a set that exists, else
    /// the set for all, else the brand set. `imported` tells whether an imported id exists. Pure.
    pub fn set_for(&self, theme: &str, imported: impl Fn(&str) -> bool) -> Choice {
        let known = |id: &String| {
            Set::from_id(id)
                .map(Choice::Builtin)
                .or_else(|| imported(id).then(|| Choice::Imported(id.clone())))
        };
        self.themes
            .get(theme)
            .and_then(known)
            .or_else(|| known(&self.set))
            .unwrap_or(Choice::Builtin(Set::Glyph))
    }
}

/// A set that can be applied.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Choice {
    Builtin(Set),
    Imported(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Look {
    set: Choice,
    tint: Rgb,
    size: u32,
}

impl Look {
    /// Whether going from `self` to `next` is worth applying the cursors again. Imported sets are
    /// not tinted. Pure.
    fn differs(&self, next: &Self) -> bool {
        self.set != next.set
            || self.size != next.size
            || (matches!(next.set, Choice::Builtin(_))
                && crate::accent::differs(self.tint, next.tint))
    }
}

/// Whether the cursors a marker speaks of are left over: the process that applied them is gone.
/// `started` tells when a running process started. An unreadable marker counts as left over. Pure.
fn left_over(marker: &str, started: impl Fn(u32) -> Option<u64>) -> bool {
    let mut parts = marker.split_whitespace();
    let pid = parts.next().and_then(|p| p.parse::<u32>().ok());
    let time = parts.next().and_then(|t| t.parse::<u64>().ok());
    match (pid, time) {
        (Some(pid), Some(time)) => started(pid) != Some(time),
        _ => true,
    }
}

/// Whether the marker names a living process other than `own`: the cursors on screen are its.
/// Pure.
fn held_by_another(marker: &str, own: u32, started: impl Fn(u32) -> Option<u64>) -> bool {
    let pid = marker
        .split_whitespace()
        .next()
        .and_then(|p| p.parse().ok());
    pid != Some(own) && !left_over(marker, started)
}

/// Whether the ending app has to put the cursors back itself: the worker did not answer in time or
/// is gone, and a marker says cursors were changed, not by another living process. Pure.
fn restore_directly(
    waited: Result<(), RecvTimeoutError>,
    marker: Option<&str>,
    own: u32,
    started: impl Fn(u32) -> Option<u64>,
) -> bool {
    waited.is_err() && marker.is_some_and(|m| !held_by_another(m, own, started))
}

fn read_marker(path: &Path) -> Option<String> {
    let bytes = std::fs::read(path).ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

/// What the state report shows.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Status {
    pub applied: bool,
    /// Size of the applied cursors, or the size they would have.
    pub size: u32,
}

/// The calls into Windows.
trait Host: Send + 'static {
    fn size(&self) -> u32;
    fn started(&self, pid: u32) -> Option<u64>;
    fn set(&mut self, role: Role, file: &Path, size: u32) -> CmdResult<()>;
    fn restore(&mut self) -> CmdResult<()>;
}

struct System;

impl Host for System {
    fn size(&self) -> u32 {
        win::cursor_size()
    }

    fn started(&self, pid: u32) -> Option<u64> {
        win::process_started(pid)
    }

    fn set(&mut self, role: Role, file: &Path, size: u32) -> CmdResult<()> {
        win::set(role, file, size)
    }

    fn restore(&mut self) -> CmdResult<()> {
        win::restore()
    }
}

enum Msg {
    Config(Config),
    /// The theme of the newest running wallpaper, `None` when none runs.
    Wallpaper(Option<String>),
    /// The colour of that wallpaper.
    Tint(Rgb),
    /// Windows reloaded its cursors or the displays changed.
    Reset,
    /// The app or the session ends: restore and apply nothing more.
    Shutdown(Option<SyncSender<()>>),
}

/// Writes the files of every role of a set into `dir`.
pub fn write_set(dir: &Path, set: Set, size: u32, tint: Rgb) -> CmdResult<Vec<(Role, PathBuf)>> {
    let fail = |e: std::io::Error| format!("cursor files: {e}");
    std::fs::create_dir_all(dir).map_err(fail)?;
    let mut files = Vec::with_capacity(Role::ALL.len());
    for role in Role::ALL {
        let art = art(set, role, size, tint);
        let bytes = art.encode().ok_or("a cursor without a picture")?;
        let path = dir.join(format!("{}.{}", role.id(), art.extension()));
        std::fs::write(&path, bytes).map_err(fail)?;
        files.push((role, path));
    }
    Ok(files)
}

struct Worker<H> {
    host: H,
    /// Holds the cache folder and the marker.
    dir: PathBuf,
    config: Config,
    theme: Option<String>,
    tint: Option<Rgb>,
    shown: Option<Look>,
    /// Some system cursor may be ours.
    ours: bool,
    closed: bool,
    /// Set by the caller the moment the app ends, ahead of the queued message.
    closing: Arc<AtomicBool>,
    status: Arc<Mutex<Status>>,
}

impl<H: Host> Worker<H> {
    fn new(host: H, dir: PathBuf, config: Config, status: Arc<Mutex<Status>>) -> Self {
        // Left by a run that could not put the cursors back.
        let ours = read_marker(&dir.join(MARKER))
            .is_some_and(|marker| left_over(&marker, |pid| host.started(pid)));
        Self {
            ours,
            host,
            dir,
            config,
            theme: None,
            tint: None,
            shown: None,
            closed: false,
            closing: Arc::default(),
            status,
        }
    }

    fn run(mut self, rx: &Receiver<Msg>) {
        self.reconcile(false);
        while let Ok(first) = rx.recv() {
            if matches!(first, Msg::Reset) {
                std::thread::sleep(SETTLE);
            }
            let mut force = false;
            let mut waiting = Vec::new();
            for msg in std::iter::once(first).chain(rx.try_iter()) {
                match msg {
                    Msg::Config(config) => self.config = config,
                    Msg::Wallpaper(theme) => {
                        if theme.is_none() {
                            self.tint = None;
                        }
                        self.theme = theme;
                    }
                    Msg::Tint(rgb) => self.tint = Some(rgb),
                    Msg::Reset => force = true,
                    Msg::Shutdown(done) => {
                        self.closed = true;
                        waiting.extend(done);
                    }
                }
            }
            self.reconcile(force);
            for done in waiting {
                let _ = done.try_send(());
            }
        }
    }

    fn wanted(&self) -> Option<Look> {
        let theme = self.theme.as_deref()?;
        let library = self.dir.join(IMPORTED);
        (!self.closed && self.config.enabled).then(|| Look {
            set: self
                .config
                .set_for(theme, |id| imported::info(&library, id).is_some()),
            tint: self.tint.unwrap_or(DEFAULT_TINT),
            size: self.host.size(),
        })
    }

    /// Brings the system cursors to what they should be now; `force` applies again even when
    /// nothing of ours changed.
    fn reconcile(&mut self, force: bool) {
        let done = match self.wanted() {
            Some(want) if force || self.shown.as_ref().is_none_or(|was| was.differs(&want)) => {
                self.apply(want)
            }
            Some(_) => Ok(()),
            None if self.ours => self.restore(),
            None => Ok(()),
        };
        if let Err(e) = done {
            eprintln!("asci-launcher: cursors: {e}");
        }
        let size = self
            .shown
            .as_ref()
            .map_or_else(|| self.host.size(), |l| l.size);
        *lock(&self.status) = Status {
            applied: self.shown.is_some(),
            size,
        };
    }

    fn closing(&self) -> bool {
        self.closing.load(Ordering::SeqCst)
    }

    fn apply(&mut self, want: Look) -> CmdResult<()> {
        let own = std::process::id();
        let taken = read_marker(&self.dir.join(MARKER))
            .is_some_and(|m| held_by_another(&m, own, |pid| self.host.started(pid)));
        // Another copy of the app keeps its cursors (and its cache) for as long as it lives.
        if taken || self.closing() {
            return Ok(());
        }
        let cache = self.dir.join(CACHE);
        let (name, files) = match &want.set {
            Choice::Builtin(set) => {
                let [r, g, b] = want.tint;
                let name = format!("{}-{r:02x}{g:02x}{b:02x}-{}", set.id(), want.size);
                let files = write_set(&cache.join(&name), *set, want.size, want.tint)?;
                (name, files)
            }
            Choice::Imported(id) => {
                let name = format!("{id}-{}", want.size);
                let library = self.dir.join(IMPORTED);
                let files = imported::render(&library, id, want.size, &cache.join(&name))?;
                (name, files)
            }
        };
        // A set without every role must not leave the previous set's cursors in the gaps.
        if self.ours && files.len() < Role::ALL.len() {
            self.restore()?;
        }
        // Writing the files took a while; the app may be ending by now.
        if self.closing() {
            return Ok(());
        }
        // Written before the first change: a crash in between must still be noticed.
        let marker = format!("{own} {}", self.host.started(own).unwrap_or_default());
        std::fs::write(self.dir.join(MARKER), marker).map_err(|e| format!("cursor marker: {e}"))?;
        self.ours = true;
        for (role, file) in &files {
            if let Err(e) = self.host.set(*role, file, want.size) {
                // Half a set is not left behind.
                self.restore()?;
                return Err(e);
            }
            // Looked at after each change, so that none outlives a restore the caller made while
            // this one was under way.
            if self.closing() {
                return self.restore();
            }
        }
        self.shown = Some(want);
        remove_others(&cache, &name);
        Ok(())
    }

    fn restore(&mut self) -> CmdResult<()> {
        self.shown = None;
        self.host.restore()?;
        self.ours = false;
        match std::fs::remove_file(self.dir.join(MARKER)) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                Err(format!("cursor marker: {e}"))
            }
            _ => Ok(()),
        }
    }
}

/// Removes every cache folder but `keep`.
fn remove_others(cache: &Path, keep: &str) {
    let Ok(entries) = std::fs::read_dir(cache) else {
        return;
    };
    for entry in entries.flatten() {
        if entry.file_name() != keep && entry.file_type().is_ok_and(|t| t.is_dir()) {
            if let Err(e) = std::fs::remove_dir_all(entry.path()) {
                eprintln!("asci-launcher: old cursor files not removed: {e}");
            }
        }
    }
}

/// Managed state: one per app. Every method only queues a message.
pub struct CursorSync {
    /// `None` when this run never touches the cursors.
    tx: Option<Mutex<Sender<Msg>>>,
    /// Where imported sets are kept; `None` together with `tx`.
    library: Option<PathBuf>,
    marker: Option<PathBuf>,
    closing: Arc<AtomicBool>,
    status: Arc<Mutex<Status>>,
}

impl CursorSync {
    /// `dir` is where the cursor files and the marker live; without it (self-test, shared player)
    /// nothing of Windows is touched.
    pub fn new(dir: Option<PathBuf>, config: Config) -> Self {
        let status = Arc::new(Mutex::new(Status::default()));
        let library = dir.as_ref().map(|d| d.join(IMPORTED));
        let marker = dir.as_ref().map(|d| d.join(MARKER));
        let closing = Arc::new(AtomicBool::new(false));
        let tx = dir.and_then(|dir| {
            let (tx, rx) = channel::<Msg>();
            let mut worker = Worker::new(System, dir, config, Arc::clone(&status));
            worker.closing = Arc::clone(&closing);
            std::thread::Builder::new()
                .name("cursors".into())
                .spawn(move || worker.run(&rx))
                .map_err(|e| eprintln!("asci-launcher: no cursor sets: {e}"))
                .ok()
                .map(|_| Mutex::new(tx))
        });
        Self {
            tx,
            library,
            marker,
            closing,
            status,
        }
    }

    fn send(&self, msg: Msg) {
        if let Some(tx) = &self.tx {
            // A worker that is gone leaves the cursors alone: the marker covers the next start.
            let _ = lock(tx).send(msg);
        }
    }

    pub fn library(&self) -> Option<&Path> {
        self.library.as_deref()
    }

    pub fn configure(&self, config: Config) {
        self.send(Msg::Config(config));
    }

    pub fn wallpaper_changed(&self, newest_theme: Option<String>) {
        self.send(Msg::Wallpaper(newest_theme));
    }

    pub fn tint(&self, rgb: Rgb) {
        self.send(Msg::Tint(rgb));
    }

    pub fn reset(&self) {
        self.send(Msg::Reset);
    }

    /// The app is ending: puts the user's cursors back without waiting.
    pub fn shutdown(&self) {
        self.closing.store(true, Ordering::SeqCst);
        self.send(Msg::Shutdown(None));
    }

    /// The same, waiting until it is done but no longer than `wait`.
    pub fn shutdown_and_wait(&self, wait: Duration) {
        self.closing.store(true, Ordering::SeqCst);
        let (done, finished) = sync_channel::<()>(1);
        self.send(Msg::Shutdown(Some(done)));
        let waited = finished.recv_timeout(wait);
        let marker = self.marker.as_deref().and_then(read_marker);
        let own = std::process::id();
        if restore_directly(waited, marker.as_deref(), own, win::process_started) {
            // The marker stays: should a change still land, the next start puts it right.
            if let Err(e) = System.restore() {
                eprintln!("asci-launcher: cursors: {e}");
            }
        }
    }

    pub fn status(&self) -> Status {
        *lock(&self.status)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Stands in for Windows: no test ever changes the real cursors.
    #[derive(Default)]
    struct Fake {
        size: u32,
        /// Running processes: (pid, start time).
        running: Vec<(u32, u64)>,
        sets: u32,
        restores: u32,
        refuse: Option<Role>,
        /// The app starts to end while the first cursor is being set.
        closes: Option<Arc<AtomicBool>>,
    }

    impl Host for Fake {
        fn size(&self) -> u32 {
            self.size
        }

        fn started(&self, pid: u32) -> Option<u64> {
            self.running
                .iter()
                .find(|(p, _)| *p == pid)
                .map(|(_, t)| *t)
        }

        fn set(&mut self, role: Role, file: &Path, _size: u32) -> CmdResult<()> {
            assert!(file.is_file());
            if self.refuse == Some(role) {
                return Err("refused".into());
            }
            self.sets += 1;
            if let Some(closing) = &self.closes {
                closing.store(true, Ordering::SeqCst);
            }
            Ok(())
        }

        fn restore(&mut self) -> CmdResult<()> {
            self.restores += 1;
            Ok(())
        }
    }

    fn config(enabled: bool) -> Config {
        Config {
            enabled,
            set: "blade".into(),
            themes: BTreeMap::new(),
        }
    }

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("zrak-cursors-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::create_dir_all(&dir);
        dir
    }

    fn worker(dir: &Path, enabled: bool) -> Worker<Fake> {
        let fake = Fake {
            size: 32,
            ..Fake::default()
        };
        Worker::new(fake, dir.to_path_buf(), config(enabled), Arc::default())
    }

    const ALL: u32 = Role::ALL.len() as u32;

    #[test]
    fn nothing_is_touched_while_off_or_without_a_wallpaper() {
        let dir = temp("off");
        let mut w = worker(&dir, false);
        w.theme = Some("eye".into());
        w.reconcile(true);
        w.config = config(true);
        w.theme = None;
        w.reconcile(true);
        assert_eq!((w.host.sets, w.host.restores), (0, 0));
        assert!(!dir.join(MARKER).exists());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_wallpaper_applies_and_its_end_restores() {
        let dir = temp("apply");
        let mut w = worker(&dir, true);
        w.theme = Some("eye".into());
        w.reconcile(false);
        assert_eq!(w.host.sets, ALL);
        assert!(dir.join(MARKER).exists() && lock(&w.status).applied);
        assert!(dir.join("cache/blade-c81e3c-32/wait.ani").is_file());
        // A small drift of the colour is left alone, a new colour is applied.
        w.tint = Some([0xc0, 0x22, 0x40]);
        w.reconcile(false);
        assert_eq!(w.host.sets, ALL);
        w.tint = Some([20, 200, 90]);
        w.reconcile(false);
        assert_eq!(w.host.sets, 2 * ALL);
        assert!(!dir.join("cache/blade-c81e3c-32").exists());
        // Windows reloaded the cursors, or the size changed.
        w.reconcile(true);
        assert_eq!(w.host.sets, 3 * ALL);
        w.host.size = 48;
        w.reconcile(false);
        assert_eq!(w.host.sets, 4 * ALL);
        assert_eq!(lock(&w.status).size, 48);
        w.theme = None;
        w.reconcile(false);
        w.reconcile(true);
        assert_eq!(w.host.restores, 1);
        assert!(!dir.join(MARKER).exists() && !lock(&w.status).applied);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_marker_from_a_crash_restores_once_at_start() {
        let dir = temp("crash");
        let _ = std::fs::write(dir.join(MARKER), b"");
        let mut w = worker(&dir, true);
        w.reconcile(false);
        w.reconcile(false);
        assert_eq!((w.host.sets, w.host.restores), (0, 1));
        assert!(!dir.join(MARKER).exists());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_refused_cursor_leaves_none_of_ours() {
        let dir = temp("refused");
        let mut w = worker(&dir, true);
        w.host.refuse = Some(Role::Cross);
        w.theme = Some("eye".into());
        w.reconcile(false);
        assert_eq!(w.host.restores, 1);
        assert!(!dir.join(MARKER).exists() && !lock(&w.status).applied);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn after_shutdown_nothing_is_applied() {
        let dir = temp("shutdown");
        let mut w = worker(&dir, true);
        let (tx, rx) = channel();
        let (done, finished) = sync_channel(1);
        let status = Arc::clone(&w.status);
        w.theme = Some("eye".into());
        let _ = tx.send(Msg::Shutdown(Some(done)));
        let _ = tx.send(Msg::Wallpaper(Some("signal".into())));
        drop(tx);
        w.run(&rx);
        assert!(finished.try_recv().is_ok());
        assert!(!lock(&status).applied && !dir.join(MARKER).exists());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_marker_is_left_over_only_when_its_process_is_gone() {
        let running = |pid| (pid == 40).then_some(7);
        assert!(!left_over("40 7", running), "the process lives");
        assert!(left_over("40 6", running), "the number was used again");
        assert!(left_over("44 7", running), "no such process");
        for unreadable in ["", "40", "x 7", "40 y"] {
            assert!(left_over(unreadable, running), "{unreadable:?}");
        }
    }

    #[test]
    fn a_living_process_keeps_its_cursors() {
        let dir = temp("second");
        let _ = std::fs::write(dir.join(MARKER), "40 7");
        let fake = Fake {
            size: 32,
            running: vec![(40, 7)],
            ..Fake::default()
        };
        let mut w = Worker::new(fake, dir.clone(), config(true), Arc::default());
        w.reconcile(false);
        assert_eq!(w.host.restores, 0);
        assert!(dir.join(MARKER).exists());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn an_imported_set_is_applied_over_the_users_own_cursors() {
        use super::super::file::cur;
        use super::super::pack::Files;
        use super::super::raster::Image;
        let dir = temp("imported");
        let mut pack = Files::default();
        let picture = Image {
            size: 32,
            rgba: vec![255; 32 * 32 * 4],
        };
        pack.files.insert("arrow.cur".into(), cur(&picture, (0, 0)));
        let Ok(done) = imported::import(&dir.join(IMPORTED), "x", &pack) else {
            panic!("not imported");
        };
        let mut w = worker(&dir, true);
        w.theme = Some("eye".into());
        w.reconcile(false);
        assert_eq!((w.host.sets, w.host.restores), (ALL, 0));
        // The full built-in set goes first, so that none of it stays in the other roles.
        w.config.set = done.id.clone();
        w.reconcile(false);
        assert_eq!((w.host.sets, w.host.restores), (ALL + 1, 1));
        assert!(dir.join(MARKER).exists());
        // Its colour does not matter.
        w.tint = Some([0, 255, 0]);
        w.reconcile(false);
        assert_eq!(w.host.sets, ALL + 1);
        let _ = imported::remove(&dir.join(IMPORTED), &done.id);
        w.reconcile(false);
        assert_eq!(w.host.sets, 2 * ALL + 1, "the brand set takes its place");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_theme_override_wins_only_when_it_names_a_set() {
        let mut c = config(true);
        c.themes.insert("eye".into(), "reticle".into());
        c.themes.insert("rain".into(), "gone".into());
        c.themes.insert("swarm".into(), "pack-0123456789ab".into());
        let has = |id: &str| id == "pack-0123456789ab";
        let builtin = Choice::Builtin;
        assert_eq!(c.set_for("eye", has), builtin(Set::Reticle));
        assert_eq!(c.set_for("rain", has), builtin(Set::Blade));
        assert_eq!(c.set_for("signal", has), builtin(Set::Blade));
        assert_eq!(
            c.set_for("swarm", has),
            Choice::Imported("pack-0123456789ab".into())
        );
        assert_eq!(c.set_for("swarm", |_| false), builtin(Set::Blade));
        c.set = "gone".into();
        assert_eq!(c.set_for("signal", has), builtin(Set::Glyph));
    }

    #[test]
    fn only_a_real_change_counts() {
        let look = Look {
            set: Choice::Builtin(Set::Glyph),
            tint: [100, 100, 100],
            size: 32,
        };
        let tinted = |tint| Look {
            tint,
            ..look.clone()
        };
        assert!(!look.differs(&tinted([112, 100, 90])));
        assert!(look.differs(&tinted([113, 100, 100])));
        assert!(look.differs(&Look {
            size: 48,
            ..look.clone()
        }));
        assert!(look.differs(&Look {
            set: Choice::Builtin(Set::Blade),
            ..look.clone()
        }));
        let imported = |tint| Look {
            set: Choice::Imported("pack-0123456789ab".into()),
            tint,
            size: 32,
        };
        assert!(!imported([0, 0, 0]).differs(&imported([255, 255, 255])));
    }

    #[test]
    fn an_ending_app_stops_between_roles() {
        let dir = temp("closing");
        let mut w = worker(&dir, true);
        w.host.closes = Some(Arc::clone(&w.closing));
        w.theme = Some("eye".into());
        w.reconcile(false);
        assert_eq!((w.host.sets, w.host.restores), (1, 1));
        assert!(!dir.join(MARKER).exists() && !lock(&w.status).applied);
        w.reconcile(true);
        assert_eq!(w.host.sets, 1);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_second_copy_applies_nothing_over_a_living_one() {
        let dir = temp("held");
        let _ = std::fs::write(dir.join(MARKER), "40 7");
        let fake = Fake {
            size: 32,
            running: vec![(40, 7)],
            ..Fake::default()
        };
        let mut w = Worker::new(fake, dir.clone(), config(true), Arc::default());
        w.theme = Some("eye".into());
        w.reconcile(true);
        w.theme = None;
        w.reconcile(true);
        assert_eq!((w.host.sets, w.host.restores), (0, 0));
        assert_eq!(read_marker(&dir.join(MARKER)).as_deref(), Some("40 7"));
        // Once it is gone the marker is taken over.
        w.host.running.clear();
        w.theme = Some("eye".into());
        w.reconcile(false);
        assert_eq!(w.host.sets, ALL);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_silent_worker_leaves_the_restore_to_the_caller() {
        let running = |pid| (pid == 40 || pid == 44).then_some(7);
        let late = Err(RecvTimeoutError::Timeout);
        let dead = Err(RecvTimeoutError::Disconnected);
        for waited in [late, dead] {
            assert!(restore_directly(waited, Some("40 7"), 40, running), "ours");
            assert!(
                restore_directly(waited, Some("48 7"), 40, running),
                "left over"
            );
            assert!(
                !restore_directly(waited, Some("44 7"), 40, running),
                "theirs"
            );
            assert!(
                !restore_directly(waited, None, 40, running),
                "nothing changed"
            );
        }
        assert!(!restore_directly(Ok(()), Some("40 7"), 40, running));
    }
}

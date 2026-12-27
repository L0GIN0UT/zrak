//! The cursors follow the running wallpaper: applied while one runs and the setting is on, put
//! back when the last one stops, when the app quits and when the Windows session ends. All cursor
//! calls and file writes happen on a thread of their own. A marker file exists while ours are
//! shown, so a run that could not restore them does it at the next start.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, sync_channel, Receiver, Sender, SyncSender};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use super::raster::Rgb;
use super::sets::{art, Role, Set};
use super::win;
use crate::settings::Settings;
use crate::util::{lock, CmdResult};

/// The tint while no wallpaper colour is known.
pub const DEFAULT_TINT: Rgb = [0xc8, 0x1e, 0x3c];
const MARKER: &str = "applied.marker";
const CACHE: &str = "cache";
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
    /// the set for all. Pure.
    pub fn set_for(&self, theme: &str) -> Set {
        self.themes
            .get(theme)
            .and_then(|id| Set::from_id(id))
            .or_else(|| Set::from_id(&self.set))
            .unwrap_or(Set::Glyph)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Look {
    set: Set,
    tint: Rgb,
    size: u32,
}

impl Look {
    /// Whether going from `self` to `next` is worth applying the cursors again. Pure.
    fn differs(self, next: Self) -> bool {
        self.set != next.set
            || self.size != next.size
            || crate::accent::differs(self.tint, next.tint)
    }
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
    fn set(&mut self, role: Role, file: &Path, size: u32) -> CmdResult<()>;
    fn restore(&mut self) -> CmdResult<()>;
}

struct System;

impl Host for System {
    fn size(&self) -> u32 {
        win::cursor_size()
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
    status: Arc<Mutex<Status>>,
}

impl<H: Host> Worker<H> {
    fn new(host: H, dir: PathBuf, config: Config, status: Arc<Mutex<Status>>) -> Self {
        Self {
            // Left by a run that could not put the cursors back.
            ours: dir.join(MARKER).exists(),
            host,
            dir,
            config,
            theme: None,
            tint: None,
            shown: None,
            closed: false,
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
        (!self.closed && self.config.enabled).then(|| Look {
            set: self.config.set_for(theme),
            tint: self.tint.unwrap_or(DEFAULT_TINT),
            size: self.host.size(),
        })
    }

    /// Brings the system cursors to what they should be now; `force` applies again even when
    /// nothing of ours changed.
    fn reconcile(&mut self, force: bool) {
        let done = match self.wanted() {
            Some(want) if force || self.shown.is_none_or(|was| was.differs(want)) => {
                self.apply(want)
            }
            Some(_) => Ok(()),
            None if self.ours => self.restore(),
            None => Ok(()),
        };
        if let Err(e) = done {
            eprintln!("asci-launcher: cursors: {e}");
        }
        let size = self.shown.map_or_else(|| self.host.size(), |l| l.size);
        *lock(&self.status) = Status {
            applied: self.shown.is_some(),
            size,
        };
    }

    fn apply(&mut self, want: Look) -> CmdResult<()> {
        let [r, g, b] = want.tint;
        let cache = self.dir.join(CACHE);
        let name = format!("{}-{r:02x}{g:02x}{b:02x}-{}", want.set.id(), want.size);
        let files = write_set(&cache.join(&name), want.set, want.size, want.tint)?;
        // Written before the first change: a crash in between must still be noticed.
        std::fs::write(self.dir.join(MARKER), b"").map_err(|e| format!("cursor marker: {e}"))?;
        self.ours = true;
        for (role, file) in &files {
            if let Err(e) = self.host.set(*role, file, want.size) {
                // Half a set is not left behind.
                self.restore()?;
                return Err(e);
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
    status: Arc<Mutex<Status>>,
}

impl CursorSync {
    /// `dir` is where the cursor files and the marker live; without it (self-test, shared player)
    /// nothing of Windows is touched.
    pub fn new(dir: Option<PathBuf>, config: Config) -> Self {
        let status = Arc::new(Mutex::new(Status::default()));
        let tx = dir.and_then(|dir| {
            let (tx, rx) = channel::<Msg>();
            let worker = Worker::new(System, dir, config, Arc::clone(&status));
            std::thread::Builder::new()
                .name("cursors".into())
                .spawn(move || worker.run(&rx))
                .map_err(|e| eprintln!("asci-launcher: no cursor sets: {e}"))
                .ok()
                .map(|_| Mutex::new(tx))
        });
        Self { tx, status }
    }

    fn send(&self, msg: Msg) {
        if let Some(tx) = &self.tx {
            // A worker that is gone leaves the cursors alone: the marker covers the next start.
            let _ = lock(tx).send(msg);
        }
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
        self.send(Msg::Shutdown(None));
    }

    /// The same, waiting until it is done but no longer than `wait`.
    pub fn shutdown_and_wait(&self, wait: Duration) {
        let (done, finished) = sync_channel::<()>(1);
        self.send(Msg::Shutdown(Some(done)));
        let _ = finished.recv_timeout(wait);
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
        sets: u32,
        restores: u32,
        refuse: Option<Role>,
    }

    impl Host for Fake {
        fn size(&self) -> u32 {
            self.size
        }

        fn set(&mut self, role: Role, file: &Path, _size: u32) -> CmdResult<()> {
            assert!(file.is_file());
            if self.refuse == Some(role) {
                return Err("refused".into());
            }
            self.sets += 1;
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
    fn a_theme_override_wins_only_when_it_names_a_set() {
        let mut c = config(true);
        c.themes.insert("eye".into(), "reticle".into());
        c.themes.insert("rain".into(), "gone".into());
        assert_eq!(c.set_for("eye"), Set::Reticle);
        assert_eq!(c.set_for("rain"), Set::Blade);
        assert_eq!(c.set_for("signal"), Set::Blade);
        c.set = "gone".into();
        assert_eq!(c.set_for("signal"), Set::Glyph);
    }

    #[test]
    fn only_a_real_change_counts() {
        let look = Look {
            set: Set::Glyph,
            tint: [100, 100, 100],
            size: 32,
        };
        assert!(!look.differs(Look {
            tint: [112, 100, 90],
            ..look
        }));
        assert!(look.differs(Look {
            tint: [113, 100, 100],
            ..look
        }));
        assert!(look.differs(Look { size: 48, ..look }));
        assert!(look.differs(Look {
            set: Set::Blade,
            ..look
        }));
    }
}

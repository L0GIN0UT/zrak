//! ffmpeg as a child process: arguments are an array built in Rust from a validated spec (never a
//! shell string, never raw text from the page), progress is read from `-progress pipe:1`, the job
//! can be cancelled, and the child dies with the app (see [`crate::winproc::KillOnCloseJob`]).

// Only part of the job table is used outside the spike's diagnostics (the converter takes the
// piped spawns), so a default build sees the rest as unused.
#![cfg_attr(not(feature = "spike"), allow(dead_code))]

use serde::Serialize;
use std::collections::{HashMap, VecDeque};
use std::io::{BufRead, BufReader, Read};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use crate::util::{lock, CmdResult};
use crate::winproc::KillOnCloseJob;

/// `CREATE_NO_WINDOW`: no console window flashes up for the child.
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const STDERR_TAIL_LINES: usize = 20;
/// At most this many encodes run at once; a third `start` is refused until one finishes.
const MAX_RUNNING_JOBS: usize = 2;
/// Finished jobs stay queryable (status, stderr tail) up to this many; older ones are forgotten.
const KEEP_FINISHED_JOBS: usize = 8;
/// A single output line is cut at this length so that a line without a newline cannot grow forever.
const MAX_LINE_BYTES: u64 = 64 * 1024;

#[derive(Debug, Default, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    /// Number of complete progress blocks received.
    pub blocks: u64,
    pub frame: u64,
    pub out_time_us: i64,
    pub speed: Option<f64>,
    pub finished: bool,
    /// Bytes written to the output so far (`total_size`); 0 until ffmpeg reports one.
    pub total_size: u64,
}

/// Feeds one `key=value` line of `-progress` output into `p`. Unknown keys are ignored.
pub fn parse_progress_line(p: &mut Progress, line: &str) {
    let Some((key, value)) = line.trim().split_once('=') else {
        return;
    };
    match key {
        "frame" => p.frame = value.trim().parse().unwrap_or(p.frame),
        "out_time_us" => p.out_time_us = value.trim().parse().unwrap_or(p.out_time_us),
        "total_size" => p.total_size = value.trim().parse().unwrap_or(p.total_size),
        "speed" => {
            p.speed = value.trim().trim_end_matches('x').trim().parse().ok();
        }
        "progress" => {
            p.blocks += 1;
            p.finished = value.trim() == "end";
        }
        _ => {}
    }
}

/// Reads `reader` to the end, handing every line to `on_line`. Bytes are decoded lossily: a line
/// that is not UTF-8 (a localized path in an ffmpeg message, say) becomes text with replacement
/// characters instead of ending the loop, because a reader that stops draining blocks ffmpeg as
/// soon as the pipe buffer is full.
pub fn drain_lines(reader: impl Read, mut on_line: impl FnMut(&str)) {
    let mut reader = BufReader::new(reader);
    let mut buf = Vec::new();
    loop {
        buf.clear();
        match reader
            .by_ref()
            .take(MAX_LINE_BYTES)
            .read_until(b'\n', &mut buf)
        {
            Ok(0) | Err(_) => break,
            Ok(_) => on_line(String::from_utf8_lossy(&buf).trim_end_matches(['\r', '\n'])),
        }
    }
}

/// Refuses a new job while `busy` jobs (running, or being started) already use every slot.
fn ensure_capacity(busy: usize) -> CmdResult<()> {
    if busy >= MAX_RUNNING_JOBS {
        Err(format!(
            "ffmpeg is already running {busy} jobs; wait for one to finish or cancel it"
        ))
    } else {
        Ok(())
    }
}

/// Which finished job ids to forget so that at most `keep` remain (the oldest go first).
fn finished_to_forget(mut finished: Vec<u32>, keep: usize) -> Vec<u32> {
    finished.sort_unstable();
    let excess = finished.len().saturating_sub(keep);
    finished.truncate(excess);
    finished
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExitInfo {
    pub code: Option<i32>,
    /// Milliseconds from start to the moment the exit was observed.
    pub at_ms: u64,
}

struct Shared {
    pid: u32,
    started: Instant,
    /// Dropped (handle closed) as soon as the exit was observed, so finished jobs hold no handle.
    child: Mutex<Option<Child>>,
    progress: Mutex<Progress>,
    stderr_tail: Mutex<VecDeque<String>>,
    exit: Mutex<Option<ExitInfo>>,
    cancelled: AtomicBool,
    /// Milliseconds from start at which a cancel was requested, if one was.
    cancel_at_ms: Mutex<Option<u64>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobStatus {
    pub id: u32,
    pub pid: u32,
    pub running: bool,
    pub cancelled: bool,
    pub exit: Option<ExitInfo>,
    pub progress: Progress,
    pub elapsed_ms: u64,
    /// Milliseconds between the cancel request and the observed exit.
    pub cancel_to_exit_ms: Option<u64>,
    pub stderr_tail: Vec<String>,
}

/// The job table and the slots reserved by starts that have not finished spawning yet. Both live
/// under one lock so that the capacity check and the reservation are a single step.
#[derive(Default)]
struct Registry {
    jobs: HashMap<u32, Arc<Shared>>,
    starting: usize,
}

pub struct FfmpegManager {
    job: KillOnCloseJob,
    registry: Mutex<Registry>,
    next_id: AtomicU32,
    /// The `ffmpeg.exe` the user pointed at (settings); `ffprobe.exe` is taken from the same folder.
    /// Used instead of PATH while the file exists.
    configured: Mutex<Option<PathBuf>>,
}

/// The program to start for `program`: the tools of the ffmpeg package come from the configured
/// folder when there is one and the file is there; everything else (an absolute path, `ping` in
/// tests) is used as given. Pure apart from the existence check.
fn resolve_program(program: &str, configured: Option<&Path>) -> PathBuf {
    if let (Some(ffmpeg), "ffmpeg" | "ffprobe") = (configured, program) {
        let picked = if program == "ffmpeg" {
            Some(ffmpeg.to_path_buf())
        } else {
            ffmpeg.parent().map(|dir| dir.join("ffprobe.exe"))
        };
        if let Some(path) = picked.filter(|p| p.is_file()) {
            return path;
        }
    }
    PathBuf::from(program)
}

/// A reserved job slot. Dropping it without [`Slot::commit`] (spawn failed, or the start panicked)
/// gives the slot back.
struct Slot<'a> {
    manager: &'a FfmpegManager,
    committed: bool,
}

impl Slot<'_> {
    /// Turns the reservation into a registered job, under one lock.
    fn commit(mut self, shared: Arc<Shared>) -> u32 {
        let id = self.manager.next_id.fetch_add(1, Ordering::Relaxed);
        let mut reg = lock(&self.manager.registry);
        reg.starting = reg.starting.saturating_sub(1);
        reg.jobs.insert(id, shared);
        self.committed = true;
        id
    }
}

impl Drop for Slot<'_> {
    fn drop(&mut self) {
        if !self.committed {
            let mut reg = lock(&self.manager.registry);
            reg.starting = reg.starting.saturating_sub(1);
        }
    }
}

fn millis(since: Instant) -> u64 {
    u64::try_from(since.elapsed().as_millis()).unwrap_or(u64::MAX)
}

impl FfmpegManager {
    pub fn new() -> CmdResult<Self> {
        Ok(Self {
            job: KillOnCloseJob::new()?,
            registry: Mutex::new(Registry::default()),
            next_id: AtomicU32::new(1),
            configured: Mutex::new(None),
        })
    }

    /// Sets (or clears) the `ffmpeg.exe` used instead of PATH.
    pub fn set_configured(&self, path: Option<PathBuf>) {
        *lock(&self.configured) = path;
    }

    pub fn configured(&self) -> Option<PathBuf> {
        lock(&self.configured).clone()
    }

    fn resolve(&self, program: &str) -> PathBuf {
        resolve_program(program, lock(&self.configured).as_deref())
    }

    /// Forgets the oldest finished jobs, then takes a slot if fewer than [`MAX_RUNNING_JOBS`] jobs
    /// are running or starting. Check and reservation happen under one lock, so concurrent starts
    /// cannot exceed the cap.
    fn reserve(&self) -> CmdResult<Slot<'_>> {
        let mut reg = lock(&self.registry);
        let mut running = 0;
        let mut finished = Vec::new();
        for (id, job) in &reg.jobs {
            if lock(&job.exit).is_some() {
                finished.push(*id);
            } else {
                running += 1;
            }
        }
        for id in finished_to_forget(finished, KEEP_FINISHED_JOBS) {
            reg.jobs.remove(&id);
        }
        ensure_capacity(running + reg.starting)?;
        reg.starting += 1;
        Ok(Slot {
            manager: self,
            committed: false,
        })
    }

    /// Starts `ffmpeg` (found on PATH) with `args`. Returns the job id.
    pub fn start(&self, args: &[String]) -> CmdResult<u32> {
        self.start_program("ffmpeg", args)
    }

    fn start_program(&self, program: &str, args: &[String]) -> CmdResult<u32> {
        let slot = self.reserve()?;
        let mut child = Command::new(self.resolve(program))
            .args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| {
                if e.kind() == std::io::ErrorKind::NotFound {
                    format!("{program} was not found on PATH")
                } else {
                    format!("could not start {program}: {e}")
                }
            })?;
        // The guarantee "the child dies with the app" must not silently fail.
        if let Err(e) = self.job.assign(&child) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(e);
        }
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        let shared = Arc::new(Shared {
            pid: child.id(),
            started: Instant::now(),
            child: Mutex::new(Some(child)),
            progress: Mutex::new(Progress::default()),
            stderr_tail: Mutex::new(VecDeque::new()),
            exit: Mutex::new(None),
            cancelled: AtomicBool::new(false),
            cancel_at_ms: Mutex::new(None),
        });

        if let Some(out) = stdout {
            let s = Arc::clone(&shared);
            thread::spawn(move || {
                drain_lines(out, |line| {
                    parse_progress_line(&mut lock(&s.progress), line)
                });
            });
        }
        if let Some(err) = stderr {
            let s = Arc::clone(&shared);
            thread::spawn(move || {
                drain_lines(err, |line| {
                    let mut tail = lock(&s.stderr_tail);
                    if tail.len() == STDERR_TAIL_LINES {
                        tail.pop_front();
                    }
                    tail.push_back(line.to_owned());
                });
            });
        }
        let s = Arc::clone(&shared);
        thread::spawn(move || loop {
            let status = lock(&s.child).as_mut().map(Child::try_wait);
            let code = match status {
                Some(Ok(None)) => {
                    thread::sleep(Duration::from_millis(5));
                    continue;
                }
                Some(Ok(Some(st))) => st.code(),
                Some(Err(_)) | None => None,
            };
            *lock(&s.exit) = Some(ExitInfo {
                code,
                at_ms: millis(s.started),
            });
            // Reap: the process is gone, so close its handle now instead of at app exit.
            *lock(&s.child) = None;
            break;
        });

        Ok(slot.commit(shared))
    }

    /// Starts `ffmpeg` with caller-chosen stdin/stdout (frame pipes) and stderr piped, already inside
    /// the kill-on-close job. The caller owns the child: it must drain stderr and reap it. Used by
    /// the export pipeline, which does not go through the job table (it has its own lifecycle).
    pub fn spawn_piped(&self, args: &[String], stdin: Stdio, stdout: Stdio) -> CmdResult<Child> {
        self.spawn_program("ffmpeg", args, stdin, stdout)
    }

    /// Like [`Self::spawn_piped`] for any tool of the ffmpeg package (`ffmpeg`, `ffprobe`).
    pub fn spawn_program(
        &self,
        program: &str,
        args: &[String],
        stdin: Stdio,
        stdout: Stdio,
    ) -> CmdResult<Child> {
        let mut child = Command::new(self.resolve(program))
            .args(args)
            .stdin(stdin)
            .stdout(stdout)
            .stderr(Stdio::piped())
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| {
                if e.kind() == std::io::ErrorKind::NotFound {
                    format!("no-ffmpeg: {program} was not found on PATH")
                } else {
                    format!("internal: could not start {program}: {e}")
                }
            })?;
        if let Err(e) = self.job.assign(&child) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(e);
        }
        Ok(child)
    }

    /// Runs a short tool to completion and returns its stdout (at most `limit` bytes). The process
    /// is killed when it runs longer than `timeout`. stderr is drained and dropped.
    pub fn run_capture(
        &self,
        program: &str,
        args: &[String],
        timeout: Duration,
        limit: usize,
    ) -> CmdResult<(Option<i32>, Vec<u8>)> {
        let mut child = self.spawn_program(program, args, Stdio::null(), Stdio::piped())?;
        let out = child.stdout.take();
        let err = child.stderr.take();
        let reader = thread::spawn(move || {
            let mut buf = Vec::new();
            if let Some(out) = out {
                let _ = out.take(limit as u64).read_to_end(&mut buf);
            }
            buf
        });
        let drain = thread::spawn(move || {
            if let Some(err) = err {
                drain_lines(err, |_| {});
            }
        });
        let started = Instant::now();
        let status = loop {
            match child.try_wait() {
                Ok(Some(st)) => break Some(st),
                Ok(None) if started.elapsed() >= timeout => {
                    let _ = child.kill();
                    let _ = child.wait();
                    break None;
                }
                Ok(None) => thread::sleep(Duration::from_millis(5)),
                Err(e) => return Err(format!("internal: {program}: {e}")),
            }
        };
        let bytes = reader.join().unwrap_or_default();
        let _ = drain.join();
        match status {
            Some(st) => Ok((st.code(), bytes)),
            None => Err(format!("unreadable: {program} did not finish in time")),
        }
    }

    fn get(&self, id: u32) -> CmdResult<Arc<Shared>> {
        lock(&self.registry)
            .jobs
            .get(&id)
            .cloned()
            .ok_or_else(|| format!("no ffmpeg job {id}"))
    }

    /// Requests cancellation: kills the process. Returns immediately; poll [`Self::status`].
    pub fn cancel(&self, id: u32) -> CmdResult<()> {
        let s = self.get(id)?;
        if lock(&s.exit).is_some() {
            return Ok(()); // already finished; nothing to cancel
        }
        s.cancelled.store(true, Ordering::Relaxed);
        *lock(&s.cancel_at_ms) = Some(millis(s.started));
        let killed = lock(&s.child).as_mut().map(Child::kill);
        match killed {
            Some(Err(e)) => Err(format!("could not stop ffmpeg: {e}")),
            Some(Ok(())) | None => Ok(()),
        }
    }

    pub fn status(&self, id: u32) -> CmdResult<JobStatus> {
        let s = self.get(id)?;
        let exit = *lock(&s.exit);
        let cancel_at = *lock(&s.cancel_at_ms);
        let cancel_to_exit_ms = match (cancel_at, exit) {
            (Some(c), Some(e)) => Some(e.at_ms.saturating_sub(c)),
            _ => None,
        };
        let tail = lock(&s.stderr_tail).iter().cloned().collect();
        let progress = lock(&s.progress).clone();
        Ok(JobStatus {
            id,
            pid: s.pid,
            running: exit.is_none(),
            cancelled: s.cancelled.load(Ordering::Relaxed),
            exit,
            progress,
            elapsed_ms: millis(s.started),
            cancel_to_exit_ms,
            stderr_tail: tail,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn collect(bytes: &[u8]) -> Vec<String> {
        let mut lines = Vec::new();
        drain_lines(Cursor::new(bytes.to_vec()), |l| lines.push(l.to_owned()));
        lines
    }

    #[test]
    fn a_configured_folder_wins_over_path_only_for_the_ffmpeg_tools() {
        let dir = std::env::temp_dir().join(format!("zrak-ffmpeg-resolve-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let ffmpeg = dir.join("ffmpeg.exe");
        let _ = std::fs::write(&ffmpeg, b"x");
        // No ffprobe next to it yet: the probe falls back to PATH, ffmpeg itself is the file.
        assert_eq!(resolve_program("ffmpeg", Some(&ffmpeg)), ffmpeg);
        assert_eq!(
            resolve_program("ffprobe", Some(&ffmpeg)),
            PathBuf::from("ffprobe")
        );
        let _ = std::fs::write(dir.join("ffprobe.exe"), b"x");
        assert_eq!(
            resolve_program("ffprobe", Some(&ffmpeg)),
            dir.join("ffprobe.exe")
        );
        assert_eq!(
            resolve_program("ping", Some(&ffmpeg)),
            PathBuf::from("ping")
        );
        assert_eq!(resolve_program("ffmpeg", None), PathBuf::from("ffmpeg"));
        // A configured file that is gone is ignored.
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(
            resolve_program("ffmpeg", Some(&ffmpeg)),
            PathBuf::from("ffmpeg")
        );
    }

    #[test]
    fn draining_continues_past_a_line_that_is_not_utf8() {
        let mut bytes = b"frame=1\nbad \xff\xfe path\r\n".to_vec();
        bytes.extend_from_slice(b"progress=end\n");
        let lines = collect(&bytes);
        assert_eq!(lines.len(), 3, "every line is delivered");
        assert_eq!(lines.first().map(String::as_str), Some("frame=1"));
        assert!(lines
            .get(1)
            .is_some_and(|l| l.starts_with("bad ") && l.ends_with(" path")));
        assert_eq!(lines.last().map(String::as_str), Some("progress=end"));
        let mut p = Progress::default();
        for l in &lines {
            parse_progress_line(&mut p, l);
        }
        assert!(p.finished, "progress after the bad line is still parsed");
    }

    #[test]
    fn a_huge_line_without_a_newline_is_cut_and_the_rest_still_read() {
        let mut bytes = vec![b'x'; usize::try_from(MAX_LINE_BYTES).unwrap_or(0) * 2 + 10];
        bytes.extend_from_slice(b"\nlast\n");
        let lines = collect(&bytes);
        assert!(lines.len() >= 3);
        assert_eq!(lines.last().map(String::as_str), Some("last"));
        assert!(lines
            .iter()
            .all(|l| l.len() <= usize::try_from(MAX_LINE_BYTES).unwrap_or(0)));
    }

    #[test]
    fn a_third_concurrent_job_is_refused() {
        assert!(ensure_capacity(0).is_ok());
        assert!(ensure_capacity(MAX_RUNNING_JOBS - 1).is_ok());
        assert!(ensure_capacity(MAX_RUNNING_JOBS).is_err());
    }

    /// A process that just waits (about 5 s), so that started jobs stay running during the test.
    fn waiter_args() -> Vec<String> {
        ["-n", "6", "127.0.0.1"].map(String::from).to_vec()
    }

    #[test]
    fn concurrent_starts_never_exceed_the_cap() -> CmdResult<()> {
        let manager = Arc::new(FfmpegManager::new()?);
        let barrier = Arc::new(std::sync::Barrier::new(8));
        let handles: Vec<_> = (0..8)
            .map(|_| {
                let (m, b) = (Arc::clone(&manager), Arc::clone(&barrier));
                thread::spawn(move || {
                    b.wait();
                    m.start_program("ping", &waiter_args())
                })
            })
            .collect();
        let mut started = Vec::new();
        for handle in handles {
            let result = handle.join().map_err(|_| "a start panicked".to_owned())?;
            if let Ok(id) = result {
                started.push(id);
            }
        }
        assert_eq!(started.len(), MAX_RUNNING_JOBS);
        assert_eq!(lock(&manager.registry).starting, 0, "no slot left reserved");
        for id in started {
            manager.cancel(id)?;
        }
        Ok(())
    }

    #[test]
    fn a_failed_spawn_gives_the_slot_back() -> CmdResult<()> {
        let manager = FfmpegManager::new()?;
        for _ in 0..(MAX_RUNNING_JOBS * 3) {
            assert!(manager.start_program("asci-no-such-program", &[]).is_err());
        }
        assert_eq!(lock(&manager.registry).starting, 0);
        let id = manager.start_program("ping", &waiter_args())?;
        assert!(manager.reserve().is_ok(), "one slot is still free");
        manager.cancel(id)
    }

    #[test]
    fn the_oldest_finished_jobs_are_forgotten_first() {
        assert_eq!(finished_to_forget(vec![5, 1, 3, 2], 2), vec![1, 2]);
        assert!(finished_to_forget(vec![1, 2], 8).is_empty());
    }

    #[test]
    fn parses_a_progress_block() {
        let mut p = Progress::default();
        for line in [
            "frame=150",
            "fps=0.00",
            "out_time_us=5000000",
            "speed=33.4x",
            "progress=continue",
            "frame=300",
            "speed=N/A",
            "progress=end",
        ] {
            parse_progress_line(&mut p, line);
        }
        assert_eq!(p.frame, 300);
        assert_eq!(p.out_time_us, 5_000_000);
        assert_eq!(p.speed, None);
        assert_eq!(p.blocks, 2);
        assert!(p.finished);
    }
}

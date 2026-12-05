//! Overall PC load as one smoothed number 0..1, for themes that "breathe" with the machine.
//!
//! WHAT IS OBSERVED: once a second, two system-wide totals. (1) CPU: the idle / kernel / user time
//! counters of the whole machine (`GetSystemTimes`), turned into a busy fraction from the change
//! since the previous reading. (2) GPU, only if the performance-counter service offers it: the sum
//! of the 3D-engine utilisation of all GPU engines (`\GPU Engine(*engtype_3D)\Utilization
//! Percentage`), clamped to 0..100. If the counters are missing or fail, the GPU is simply absent
//! and the CPU alone is used. The combined value is `max(cpu, gpu)`.
//!
//! WHAT IS NOT OBSERVED: no process is started, nothing is read per process (the counter array's
//! instance names carry process ids; they are never read, only the values are summed), no window
//! titles, no file or network access. Nothing is written to disk and nothing is sent anywhere; no
//! telemetry. Only the one smoothed number leaves this module.
//!
//! The sampler thread runs only while the page keeps asking for samples with the "PC load"
//! reaction on (it stops a few seconds after the last request) and not at all with `--no-load`.

use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use windows::core::w;
use windows::Win32::Foundation::FILETIME;
use windows::Win32::System::Performance::{
    PdhAddEnglishCounterW, PdhCloseQuery, PdhCollectQueryData, PdhGetFormattedCounterArrayW,
    PdhOpenQueryW, PDH_FMT_COUNTERVALUE_ITEM_W, PDH_FMT_DOUBLE, PDH_HCOUNTER, PDH_HQUERY,
    PDH_MORE_DATA,
};
use windows::Win32::System::Threading::GetSystemTimes;

/// Sampling period: 1 Hz.
const SAMPLE_INTERVAL: Duration = Duration::from_secs(1);
/// The sampler stops when nobody has asked for the load for this long.
const IDLE_STOP: Duration = Duration::from_secs(4);
/// Smoothing time constants: the value rises in about 1.5 s and falls in about 4 s.
const ATTACK_SECS: f32 = 1.5;
const RELEASE_SECS: f32 = 4.0;

/// Cumulative system times in 100 ns units. `kernel` includes `idle`, as `GetSystemTimes` reports.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CpuTimes {
    pub idle: u64,
    pub kernel: u64,
    pub user: u64,
}

/// Busy fraction 0..1 between two readings; `None` when no time has passed (or the counters went
/// backwards).
pub fn cpu_fraction(prev: CpuTimes, now: CpuTimes) -> Option<f32> {
    let idle = now.idle.checked_sub(prev.idle)?;
    let kernel = now.kernel.checked_sub(prev.kernel)?;
    let user = now.user.checked_sub(prev.user)?;
    let total = kernel.checked_add(user)?;
    if total == 0 {
        return None;
    }
    let busy = total.saturating_sub(idle);
    #[allow(clippy::cast_precision_loss)]
    Some((busy as f64 / total as f64).clamp(0.0, 1.0) as f32)
}

/// Sum of per-engine percentages as a 0..1 load. Non-finite and negative values count as 0.
pub fn gpu_fraction(percentages: &[f64]) -> f32 {
    let sum: f64 = percentages
        .iter()
        .map(|p| if p.is_finite() { p.max(0.0) } else { 0.0 })
        .sum();
    #[allow(clippy::cast_possible_truncation)]
    {
        (sum.clamp(0.0, 100.0) / 100.0) as f32
    }
}

/// `max(cpu, gpu)`, with a missing GPU ignored; `None` when neither is known.
pub fn combine(cpu: Option<f32>, gpu: Option<f32>) -> Option<f32> {
    match (cpu, gpu) {
        (Some(c), Some(g)) => Some(c.max(g)),
        (c, g) => c.or(g),
    }
}

/// One-pole smoothing with different rise and fall times. `dt` is the time since the last step.
pub fn smooth(prev: f32, target: f32, dt: f32) -> f32 {
    let tau = if target > prev {
        ATTACK_SECS
    } else {
        RELEASE_SECS
    };
    let k = 1.0 - (-dt.max(0.0) / tau).exp();
    (prev + (target - prev) * k).clamp(0.0, 1.0)
}

fn filetime_u64(t: FILETIME) -> u64 {
    (u64::from(t.dwHighDateTime) << 32) | u64::from(t.dwLowDateTime)
}

fn read_cpu_times() -> Option<CpuTimes> {
    let (mut idle, mut kernel, mut user) = (
        FILETIME::default(),
        FILETIME::default(),
        FILETIME::default(),
    );
    // SAFETY: the three pointers are valid for writes for the duration of the call.
    unsafe { GetSystemTimes(Some(&mut idle), Some(&mut kernel), Some(&mut user)) }.ok()?;
    Some(CpuTimes {
        idle: filetime_u64(idle),
        kernel: filetime_u64(kernel),
        user: filetime_u64(user),
    })
}

/// The 3D-engine utilisation counters of every GPU engine (a wildcard path, one query).
struct GpuCounters {
    query: PDH_HQUERY,
    counter: PDH_HCOUNTER,
}

impl GpuCounters {
    /// `None` when the counters do not exist on this machine or the query cannot be built.
    fn open() -> Option<Self> {
        let mut query = PDH_HQUERY::default();
        // SAFETY: `query` is a valid out pointer; a null data source means the live system.
        if unsafe { PdhOpenQueryW(windows::core::PCWSTR::null(), 0, &mut query) } != 0 {
            return None;
        }
        let mut counter = PDH_HCOUNTER::default();
        // SAFETY: `query` is open; the path is a static, NUL-terminated wide string.
        let status = unsafe {
            PdhAddEnglishCounterW(
                query,
                w!("\\GPU Engine(*engtype_3D)\\Utilization Percentage"),
                0,
                &mut counter,
            )
        };
        let me = Self { query, counter };
        if status != 0 {
            return None; // `me` is dropped here and closes the query
        }
        // A rate needs two collections: this is the baseline; the next one gives values.
        // SAFETY: `query` is open.
        let _ = unsafe { PdhCollectQueryData(me.query) };
        Some(me)
    }

    /// Summed 3D utilisation of all engines as a 0..1 fraction; `None` if it cannot be read now.
    fn read(&self) -> Option<f32> {
        // SAFETY: `query` is open.
        if unsafe { PdhCollectQueryData(self.query) } != 0 {
            return None;
        }
        let mut bytes = 0u32;
        let mut count = 0u32;
        // SAFETY: a null buffer with size 0 asks for the required size.
        let status = unsafe {
            PdhGetFormattedCounterArrayW(self.counter, PDH_FMT_DOUBLE, &mut bytes, &mut count, None)
        };
        if status != PDH_MORE_DATA || bytes == 0 {
            return None;
        }
        // u64 elements keep the buffer 8-byte aligned, as the item struct requires.
        let mut buf = vec![0u64; (bytes as usize).div_ceil(8)];
        let items = buf.as_mut_ptr().cast::<PDH_FMT_COUNTERVALUE_ITEM_W>();
        // SAFETY: `buf` is at least `bytes` long and aligned for the item type.
        let status = unsafe {
            PdhGetFormattedCounterArrayW(
                self.counter,
                PDH_FMT_DOUBLE,
                &mut bytes,
                &mut count,
                Some(items),
            )
        };
        if status != 0 {
            return None;
        }
        let mut values = Vec::with_capacity(count as usize);
        for i in 0..count as usize {
            // SAFETY: PDH filled `count` items at the start of the buffer; only the numeric value
            // is read, the instance name (which carries a process id) never is.
            let item = unsafe { &*items.add(i) };
            // CStatus 0 = valid data, 1 = new data.
            if item.FmtValue.CStatus <= 1 {
                // SAFETY: the format was requested as double.
                values.push(unsafe { item.FmtValue.Anonymous.doubleValue });
            }
        }
        Some(gpu_fraction(&values))
    }
}

impl Drop for GpuCounters {
    fn drop(&mut self) {
        // SAFETY: `query` was opened by `open` and is closed exactly once.
        let _ = unsafe { PdhCloseQuery(self.query) };
    }
}

/// One raw reading: both parts are fractions 0..1, either may be absent.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Reading {
    pub cpu: Option<f32>,
    pub gpu: Option<f32>,
}

/// Unsmoothed sampler: keeps the previous CPU times and the GPU query. Used by the sampler thread
/// and by the selftest.
pub struct Sampler {
    prev: Option<CpuTimes>,
    gpu: Option<GpuCounters>,
}

impl Sampler {
    pub fn new() -> Self {
        Self {
            prev: read_cpu_times(),
            gpu: GpuCounters::open(),
        }
    }

    /// Whether the GPU counters could be opened on this machine.
    #[cfg_attr(not(feature = "spike"), allow(dead_code))]
    pub fn gpu_available(&self) -> bool {
        self.gpu.is_some()
    }

    /// Reads both parts; the change since the previous call is what counts.
    pub fn sample(&mut self) -> Reading {
        let now = read_cpu_times();
        let cpu = match (self.prev, now) {
            (Some(p), Some(n)) => cpu_fraction(p, n),
            _ => None,
        };
        self.prev = now;
        let gpu = self.gpu.as_ref().and_then(GpuCounters::read);
        Reading { cpu, gpu }
    }
}

struct Inner {
    enabled: bool,
    /// The smoothed load as `f32` bits; `NO_VALUE` until the first sample.
    level_bits: AtomicU32,
    gpu_seen: AtomicBool,
    running: AtomicBool,
    last_touch_ms: AtomicU64,
    origin: Instant,
}

const NO_VALUE: u32 = u32::MAX;

impl Inner {
    fn now_ms(&self) -> u64 {
        u64::try_from(self.origin.elapsed().as_millis()).unwrap_or(u64::MAX)
    }

    fn idle(&self) -> bool {
        let idle_ms = self
            .now_ms()
            .saturating_sub(self.last_touch_ms.load(Ordering::SeqCst));
        idle_ms >= u64::try_from(IDLE_STOP.as_millis()).unwrap_or(u64::MAX)
    }
}

/// Shared smoothed load plus the lazily started sampler thread.
#[derive(Clone)]
pub struct SysLoad(Arc<Inner>);

impl SysLoad {
    pub fn new(enabled: bool) -> Self {
        Self(Arc::new(Inner {
            enabled,
            level_bits: AtomicU32::new(NO_VALUE),
            gpu_seen: AtomicBool::new(false),
            running: AtomicBool::new(false),
            last_touch_ms: AtomicU64::new(0),
            origin: Instant::now(),
        }))
    }

    /// Whether load sampling is available at all (`--no-load` turns it off).
    #[cfg_attr(not(feature = "spike"), allow(dead_code))]
    pub fn enabled(&self) -> bool {
        self.0.enabled
    }

    /// Whether the sampler thread is running right now.
    #[cfg_attr(not(feature = "spike"), allow(dead_code))]
    pub fn is_running(&self) -> bool {
        self.0.running.load(Ordering::SeqCst)
    }

    /// The smoothed load 0..1, or `None` before the first sample or when sampling is off.
    pub fn level(&self) -> Option<f32> {
        let bits = self.0.level_bits.load(Ordering::Relaxed);
        (bits != NO_VALUE).then(|| f32::from_bits(bits))
    }

    /// Whether the GPU counters contributed to the last readings.
    #[cfg_attr(not(feature = "spike"), allow(dead_code))]
    pub fn gpu_seen(&self) -> bool {
        self.0.gpu_seen.load(Ordering::Relaxed)
    }

    /// Called by every sample request while the reaction is on: marks the page as alive and
    /// starts the sampler if needed. Same stop / restart handshake as the key counter.
    pub fn touch(&self) {
        let inner = &self.0;
        if !inner.enabled {
            return;
        }
        inner.last_touch_ms.store(inner.now_ms(), Ordering::SeqCst);
        if !inner.running.swap(true, Ordering::SeqCst) {
            let shared = Arc::clone(inner);
            let spawned = std::thread::Builder::new()
                .name("sys-load".into())
                .spawn(move || run(&shared));
            if spawned.is_err() {
                inner.running.store(false, Ordering::SeqCst);
            }
        }
    }
}

/// Clears the `running` flag if the sampler unwinds, so a later `touch` can start a new one.
struct PanicGuard<'a>(&'a Inner);

impl Drop for PanicGuard<'_> {
    fn drop(&mut self) {
        if std::thread::panicking() {
            self.0.running.store(false, Ordering::SeqCst);
        }
    }
}

fn run(inner: &Inner) {
    let _guard = PanicGuard(inner);
    // The PDH query lives on this thread only.
    let mut sampler = Sampler::new();
    let mut level: Option<f32> = None;
    let mut last = Instant::now();
    loop {
        std::thread::sleep(SAMPLE_INTERVAL);
        let dt = last.elapsed().as_secs_f32();
        last = Instant::now();
        let reading = sampler.sample();
        if let Some(target) = combine(reading.cpu, reading.gpu) {
            let next = level.map_or(target, |p| smooth(p, target, dt));
            level = Some(next);
            inner
                .gpu_seen
                .store(reading.gpu.is_some(), Ordering::Relaxed);
            inner.level_bits.store(next.to_bits(), Ordering::Relaxed);
        }
        if inner.idle() {
            inner.running.store(false, Ordering::SeqCst);
            // A request may have arrived between the check and the store: take the thread back
            // unless a newer sampler has already been started for it.
            if inner.idle() || inner.running.swap(true, Ordering::SeqCst) {
                // Forget the old value so a later start does not show a stale load.
                inner.level_bits.store(NO_VALUE, Ordering::Relaxed);
                return;
            }
            level = None;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const fn t(idle: u64, kernel: u64, user: u64) -> CpuTimes {
        CpuTimes { idle, kernel, user }
    }

    #[test]
    fn cpu_fraction_is_busy_share_of_the_interval() {
        // 1000 total units, 250 idle (kernel includes idle) -> 75 % busy
        let f = cpu_fraction(t(0, 0, 0), t(250, 600, 400)).unwrap_or(-1.0);
        assert!((f - 0.75).abs() < 1e-6, "{f}");
        // fully idle
        let f = cpu_fraction(t(10, 20, 5), t(110, 120, 5)).unwrap_or(-1.0);
        assert!(f.abs() < 1e-6, "{f}");
        // fully busy
        let f = cpu_fraction(t(0, 0, 0), t(0, 100, 100)).unwrap_or(-1.0);
        assert!((f - 1.0).abs() < 1e-6, "{f}");
    }

    #[test]
    fn cpu_fraction_rejects_empty_and_backwards_intervals() {
        assert_eq!(cpu_fraction(t(5, 5, 5), t(5, 5, 5)), None);
        assert_eq!(cpu_fraction(t(10, 10, 10), t(5, 20, 20)), None);
    }

    #[test]
    fn cpu_fraction_stays_in_range_when_idle_exceeds_total() {
        // inconsistent counters must not give a negative or > 1 value
        let f = cpu_fraction(t(0, 0, 0), t(500, 100, 100)).unwrap_or(-1.0);
        assert!((0.0..=1.0).contains(&f), "{f}");
    }

    #[test]
    fn gpu_fraction_sums_engines_and_clamps() {
        assert!((gpu_fraction(&[10.0, 15.0]) - 0.25).abs() < 1e-6);
        assert!((gpu_fraction(&[80.0, 70.0]) - 1.0).abs() < 1e-6);
        assert!(gpu_fraction(&[]).abs() < 1e-9);
        assert!(gpu_fraction(&[f64::NAN, -5.0, f64::INFINITY]).abs() < 1e-9);
    }

    #[test]
    fn combine_takes_the_busier_part_and_tolerates_a_missing_gpu() {
        assert_eq!(combine(Some(0.2), Some(0.6)), Some(0.6));
        assert_eq!(combine(Some(0.7), Some(0.1)), Some(0.7));
        assert_eq!(combine(Some(0.4), None), Some(0.4));
        assert_eq!(combine(None, Some(0.3)), Some(0.3));
        assert_eq!(combine(None, None), None);
    }

    #[test]
    fn smoothing_rises_faster_than_it_falls_and_never_overshoots() {
        let up = smooth(0.0, 1.0, 1.0);
        let down = 1.0 - smooth(1.0, 0.0, 1.0);
        assert!(up > down, "attack {up} must be faster than release {down}");
        // about 1 - e^(-1/1.5) = 0.487 after one second of attack
        assert!((up - 0.4866).abs() < 0.01, "{up}");
        let mut v = 0.0;
        for _ in 0..60 {
            v = smooth(v, 0.8, 1.0);
            assert!(v <= 0.8 + 1e-6);
        }
        assert!((v - 0.8).abs() < 1e-3, "{v}");
        assert!((smooth(0.5, 0.5, 1.0) - 0.5).abs() < 1e-9);
        assert!((smooth(0.3, 0.9, 0.0) - 0.3).abs() < 1e-9);
    }

    #[test]
    fn a_disabled_meter_never_starts_a_thread_or_reports_a_value() {
        let m = SysLoad::new(false);
        m.touch();
        assert!(!m.is_running());
        assert_eq!(m.level(), None);
    }

    #[test]
    fn the_live_sampler_reads_a_value_in_range() {
        let mut s = Sampler::new();
        std::thread::sleep(Duration::from_millis(300));
        let r = s.sample();
        for v in [r.cpu, r.gpu].into_iter().flatten() {
            assert!((0.0..=1.0).contains(&v), "{v}");
        }
    }
}

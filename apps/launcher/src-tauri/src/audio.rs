//! System audio level: the peak of what the PC is playing, from WASAPI `IAudioMeterInformation`
//! on the default render endpoint. No capture stream is opened and no audio data is read. The
//! spectrum of the same output lives in `loopback.rs`. `--no-audio` turns this meter off too.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use windows::Win32::Media::Audio::Endpoints::IAudioMeterInformation;
use windows::Win32::Media::Audio::{eConsole, eRender, IMMDeviceEnumerator, MMDeviceEnumerator};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED,
};

use crate::util::{lock, CmdResult};

/// Balances `CoInitializeEx` on the calling thread. Declared before any COM object so that it is
/// dropped after them.
pub(crate) struct ComGuard(bool);

impl ComGuard {
    pub(crate) fn new() -> Self {
        // SAFETY: initialising COM on the current thread; paired with CoUninitialize in Drop only
        // when this call succeeded (RPC_E_CHANGED_MODE leaves the existing apartment untouched).
        let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        Self(hr.is_ok())
    }
}

impl Drop for ComGuard {
    fn drop(&mut self) {
        if self.0 {
            // SAFETY: matches the successful CoInitializeEx in `new` on this same thread.
            unsafe { CoUninitialize() };
        }
    }
}

thread_local! {
    static THREAD_COM: ComGuard = ComGuard::new();
}

/// Initialises COM once for the calling thread and keeps it until the thread ends. The cached meter
/// outlives single calls, so the apartment it lives in must not be torn down after each read.
fn ensure_com() {
    THREAD_COM.with(|_| {});
}

/// Looks up the current default playback device and its peak meter. COM must be initialised on the
/// calling thread.
fn resolve_meter() -> CmdResult<IAudioMeterInformation> {
    // SAFETY: the caller holds a `ComGuard`; the intermediate interfaces are released on return.
    unsafe {
        let enumerator: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
                .map_err(|e| format!("MMDeviceEnumerator: {e}"))?;
        let device = enumerator
            .GetDefaultAudioEndpoint(eRender, eConsole)
            .map_err(|e| format!("no default playback device: {e}"))?;
        device
            .Activate(CLSCTX_ALL, None)
            .map_err(|e| format!("IAudioMeterInformation: {e}"))
    }
}

/// Peak sample level 0.0..=1.0 of the default playback device right now (0 when silent).
/// The device is looked up on every call so a changed default device is picked up.
pub fn peak() -> CmdResult<f32> {
    let _com = ComGuard::new();
    let meter = resolve_meter()?;
    // SAFETY: `meter` is a live interface obtained on this thread.
    unsafe { meter.GetPeakValue() }
        .map(sanitize)
        .map_err(|e| format!("GetPeakValue: {e}"))
}

/// A meter reading as a level: NaN and negatives become 0, anything above 1 is clamped.
pub fn sanitize(v: f32) -> f32 {
    if v.is_nan() {
        0.0
    } else {
        v.clamp(0.0, 1.0)
    }
}

/// How long a resolved meter is reused before the default device is looked up again (a changed
/// default device is picked up within this time).
const REFRESH: Duration = Duration::from_secs(2);
/// After a failed lookup (no device) the next attempt waits this long.
const RETRY: Duration = Duration::from_secs(1);

/// A meter that may move between threads.
struct SendMeter(IAudioMeterInformation);

// SAFETY: the meter is created and used only on threads that joined the multithreaded COM
// apartment (`ensure_com`), where interface pointers may be called from any thread; every access
// goes through the `Mutex` in `AudioMeter`, so calls never overlap.
unsafe impl Send for SendMeter {}

struct Cache {
    meter: Option<SendMeter>,
    refresh_at: Instant,
    retry_at: Instant,
}

/// Cached peak meter for the high-rate sampler: the device is resolved once per [`REFRESH`], not
/// on every read. Any failure reads as silence and heals itself when a device is available again.
pub struct AudioMeter {
    enabled: bool,
    cache: Mutex<Cache>,
}

impl AudioMeter {
    pub fn new(enabled: bool) -> Self {
        let now = Instant::now();
        Self {
            enabled,
            cache: Mutex::new(Cache {
                meter: None,
                refresh_at: now,
                retry_at: now,
            }),
        }
    }

    /// Whether the meter is on at all (`--no-audio` turns it off).
    pub fn enabled(&self) -> bool {
        self.enabled
    }

    /// Current level 0..=1; 0 when disabled, there is no device or the read failed.
    pub fn level(&self) -> f32 {
        if !self.enabled {
            return 0.0;
        }
        ensure_com();
        let now = Instant::now();
        let mut c = lock(&self.cache);
        let due = if c.meter.is_some() {
            now >= c.refresh_at
        } else {
            now >= c.retry_at
        };
        if due {
            match resolve_meter() {
                Ok(m) => {
                    c.meter = Some(SendMeter(m));
                    c.refresh_at = now + REFRESH;
                }
                Err(_) => {
                    c.meter = None;
                    c.retry_at = now + RETRY;
                }
            }
        }
        let Some(meter) = c.meter.as_ref() else {
            return 0.0;
        };
        // SAFETY: `meter` is a live interface; a removed device makes the call fail, handled below.
        match unsafe { meter.0.GetPeakValue() } {
            Ok(v) => sanitize(v),
            Err(_) => {
                c.meter = None;
                c.retry_at = now + RETRY;
                0.0
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_keeps_levels_in_range() {
        assert_eq!(sanitize(f32::NAN), 0.0);
        assert_eq!(sanitize(-0.5), 0.0);
        assert_eq!(sanitize(0.25), 0.25);
        assert_eq!(sanitize(3.0), 1.0);
        assert_eq!(sanitize(f32::INFINITY), 1.0);
    }

    #[test]
    fn the_meter_never_fails_and_stays_in_range() {
        // With or without an audio device the answer is a level, not an error.
        let meter = AudioMeter::new(true);
        for _ in 0..5 {
            let v = meter.level();
            assert!((0.0..=1.0).contains(&v));
        }
    }

    #[test]
    fn a_disabled_meter_reads_zero_without_touching_the_device() {
        let meter = AudioMeter::new(false);
        assert!(!meter.enabled());
        assert_eq!(meter.level(), 0.0);
    }
}

//! Spectrum of the sound the PC is playing, from a WASAPI LOOPBACK stream of the default OUTPUT
//! device.
//!
//! PRIVACY: this is the output mix only, i.e. what the speakers or headphones are told to play. No
//! capture endpoint (microphone, line in) is ever enumerated or opened: the only device looked up
//! is `GetDefaultAudioEndpoint(eRender, ..)` and the stream is opened with
//! `AUDCLNT_STREAMFLAGS_LOOPBACK`. The audio samples never leave the capture thread: they are read
//! into one small reusable buffer, folded to mono, analysed (`spectrum.rs`) and overwritten. Nothing
//! is recorded, written to disk, logged or sent anywhere, and no sample reaches the page. Only
//! [`BANDS`] loudness levels (0..=255 each, a coarse picture of which pitches are loud right now)
//! are published. There is no telemetry. `--no-audio` turns the stream (and the peak meter) off.
//!
//! LIFECYCLE: like the key poller, the thread starts on demand (every sample request calls
//! `touch`), stops about a second after the last request (minimised, covered, paused page) and does
//! not exist at all with `--no-audio`. While it runs it survives everything the audio stack can do
//! to it: no device, a switched default device, a format change, an application holding the device
//! exclusively, silence (WASAPI delivers no packets then, so zeros are fed and the bands decay).
//! Failures never end the thread; it retries with an exponential back-off, so there is no busy loop.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use windows::Win32::Media::Audio::{
    eConsole, eRender, IAudioCaptureClient, IAudioClient, IMMDeviceEnumerator, MMDeviceEnumerator,
    AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK, WAVEFORMATEX, WAVEFORMATEXTENSIBLE,
};
use windows::Win32::System::Com::{CoCreateInstance, CoTaskMemFree, CLSCTX_ALL};

use crate::audio::ComGuard;
use crate::spectrum::{quantise, Analyzer, BANDS};
use crate::util::lock;

/// Timing knobs; the defaults are what ships, tests shrink them.
#[derive(Clone, Copy)]
struct Timing {
    /// How often the stream is drained (the device buffer holds 200 ms).
    poll: Duration,
    /// The thread stops when nobody has asked for bands for this long.
    idle_stop: Duration,
    /// First retry delay after a failure; doubles up to `backoff_max`.
    backoff_base: Duration,
    backoff_max: Duration,
    /// No packets for this long counts as silence (zeros are fed so the bands decay).
    silence_after: Duration,
    /// How often the default device is compared with the one in use.
    device_check: Duration,
    /// A session shorter than this does not reset the back-off.
    stable_after: Duration,
    /// After the thread panicked, `touch` refuses to start a new one for this long (no spawn storm).
    panic_cooldown: Duration,
}

const TIMING: Timing = Timing {
    poll: Duration::from_millis(10),
    idle_stop: Duration::from_secs(1),
    backoff_base: Duration::from_millis(500),
    backoff_max: Duration::from_secs(5),
    silence_after: Duration::from_millis(100),
    device_check: Duration::from_secs(2),
    stable_after: Duration::from_secs(5),
    panic_cooldown: Duration::from_secs(5),
};

/// A stream of mono samples. `read` appends what arrived since the last call; an error means the
/// stream is gone (device removed, format changed) and the session ends.
trait Source {
    fn rate(&self) -> u32;
    fn read(&mut self, out: &mut Vec<f32>) -> Result<(), String>;
    /// True when the default output device is no longer the one this stream was opened on.
    fn default_changed(&mut self) -> bool;
}

type Opener = dyn Fn() -> Result<Box<dyn Source>, String> + Send + Sync;

struct Inner {
    enabled: bool,
    running: AtomicBool,
    /// A stream is open right now (bands are meaningful, possibly all zero).
    active: AtomicBool,
    last_touch_ms: AtomicU64,
    /// Milliseconds since `origin` of the last panic of the thread, plus one (0 = never).
    panicked_at_ms: AtomicU64,
    origin: Instant,
    timing: Timing,
    open: Box<Opener>,
    bands: Mutex<[u8; BANDS]>,
}

impl Inner {
    fn now_ms(&self) -> u64 {
        u64::try_from(self.origin.elapsed().as_millis()).unwrap_or(u64::MAX)
    }

    fn idle(&self) -> bool {
        let idle_ms = self
            .now_ms()
            .saturating_sub(self.last_touch_ms.load(Ordering::SeqCst));
        idle_ms >= u64::try_from(self.timing.idle_stop.as_millis()).unwrap_or(u64::MAX)
    }

    fn clear(&self) {
        *lock(&self.bands) = [0; BANDS];
    }

    /// True while a restart after a panic is still refused.
    fn cooling_down(&self) -> bool {
        let at = self.panicked_at_ms.load(Ordering::SeqCst);
        let cooldown = u64::try_from(self.timing.panic_cooldown.as_millis()).unwrap_or(u64::MAX);
        at != 0 && self.now_ms() < (at - 1).saturating_add(cooldown)
    }
}

/// Shared handle to the on-demand capture thread and its latest band vector.
#[derive(Clone)]
pub struct Loopback(Arc<Inner>);

impl Loopback {
    pub fn new(enabled: bool) -> Self {
        Self::with(enabled, TIMING, Box::new(open_default))
    }

    fn with(enabled: bool, timing: Timing, open: Box<Opener>) -> Self {
        Self(Arc::new(Inner {
            enabled,
            running: AtomicBool::new(false),
            active: AtomicBool::new(false),
            last_touch_ms: AtomicU64::new(0),
            panicked_at_ms: AtomicU64::new(0),
            origin: Instant::now(),
            timing,
            open,
            bands: Mutex::new([0; BANDS]),
        }))
    }

    /// Whether capture is on at all (`--no-audio` turns it off).
    #[cfg_attr(not(feature = "spike"), allow(dead_code))]
    pub fn enabled(&self) -> bool {
        self.0.enabled
    }

    /// Whether the capture thread is running right now.
    #[cfg_attr(not(feature = "spike"), allow(dead_code))]
    pub fn is_running(&self) -> bool {
        self.0.running.load(Ordering::SeqCst)
    }

    /// Called by every sample request: marks the page as alive and starts the thread if needed.
    /// Same store-then-load handshake with the thread's stop path as `KeyCounter::touch`.
    pub fn touch(&self) {
        let inner = &self.0;
        if !inner.enabled {
            return;
        }
        inner.last_touch_ms.store(inner.now_ms(), Ordering::SeqCst);
        if inner.cooling_down() {
            return; // the thread panicked a moment ago: wait instead of spawning again and again
        }
        if !inner.running.swap(true, Ordering::SeqCst) {
            let shared = Arc::clone(inner);
            let spawned = std::thread::Builder::new()
                .name("audio-loopback".into())
                .spawn(move || thread_main(&shared));
            if spawned.is_err() {
                inner.running.store(false, Ordering::SeqCst);
            }
        }
    }

    /// The latest band levels (0..=255, low to high) while a stream is open; `None` when disabled,
    /// not started yet, or no output device can be opened (the page then falls back to the level).
    pub fn bands(&self) -> Option<[u8; BANDS]> {
        let inner = &self.0;
        (inner.enabled && inner.active.load(Ordering::SeqCst)).then(|| *lock(&inner.bands))
    }
}

/// Clears `running` and `active` if the thread unwinds, so a later `touch` can start a new one.
struct PanicGuard<'a>(&'a Inner);

impl Drop for PanicGuard<'_> {
    fn drop(&mut self) {
        if std::thread::panicking() {
            self.0
                .panicked_at_ms
                .store(self.0.now_ms().saturating_add(1), Ordering::SeqCst);
            self.0.active.store(false, Ordering::SeqCst);
            self.0.running.store(false, Ordering::SeqCst);
        }
    }
}

/// Sleeps `total` in short slices; returns early (true) when the page stopped asking.
fn sleep_unless_idle(inner: &Inner, total: Duration) -> bool {
    let end = Instant::now() + total;
    loop {
        if inner.idle() {
            return true;
        }
        let left = end.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return false;
        }
        std::thread::sleep(left.min(Duration::from_millis(20)));
    }
}

fn backoff(t: &Timing, failures: u32) -> Duration {
    let shift = failures.saturating_sub(1).min(16);
    t.backoff_base
        .saturating_mul(1u32 << shift)
        .min(t.backoff_max)
}

fn thread_main(inner: &Inner) {
    let _guard = PanicGuard(inner);
    // Declared before anything that holds a COM interface, so it is dropped after all of them.
    let _com = ComGuard::new();
    let mut failures = 0u32;
    loop {
        if inner.idle() && stop(inner) {
            return;
        }
        if let Ok(mut source) = (inner.open)() {
            let started = Instant::now();
            run_session(inner, source.as_mut());
            inner.active.store(false, Ordering::SeqCst);
            inner.clear();
            drop(source);
            if started.elapsed() >= inner.timing.stable_after {
                failures = 0;
            }
        }
        if inner.idle() {
            if stop(inner) {
                return;
            }
            failures = 0;
            continue;
        }
        failures = failures.saturating_add(1);
        sleep_unless_idle(inner, backoff(&inner.timing, failures));
    }
}

/// Ends the thread unless a request arrived in the meantime. True = the thread must return.
fn stop(inner: &Inner) -> bool {
    inner.running.store(false, Ordering::SeqCst);
    // A request may have arrived between the idle check and the store: take the thread back unless
    // a newer thread has already been started for it.
    inner.idle() || inner.running.swap(true, Ordering::SeqCst)
}

/// Reads one open stream until it fails, the default device changes or the page stops asking.
fn run_session(inner: &Inner, source: &mut dyn Source) {
    let t = inner.timing;
    let rate = source.rate();
    let mut analyzer = Analyzer::new(rate);
    let mut mono: Vec<f32> = Vec::with_capacity(rate as usize / 10);
    inner.clear();
    inner.active.store(true, Ordering::SeqCst);
    let mut last_data = Instant::now();
    let mut last_tick = last_data;
    let mut last_device_check = last_data;
    // Only silence has been fed since the bands last read all zero: nothing to analyse, so the FFT
    // is skipped and the stream is polled less often (the device buffer holds 200 ms).
    let mut quiet = false;
    loop {
        if inner.idle() {
            return;
        }
        std::thread::sleep(if quiet { t.poll * 5 } else { t.poll });
        mono.clear();
        if source.read(&mut mono).is_err() {
            return;
        }
        let now = Instant::now();
        let produced = if mono.is_empty() {
            if quiet {
                false
            } else if now.duration_since(last_data) >= t.silence_after {
                // Nothing is playing: WASAPI sends no packets. Feed the time that passed as zeros.
                let elapsed = now
                    .duration_since(last_tick)
                    .min(Duration::from_millis(100));
                let n = (elapsed.as_secs_f64() * f64::from(rate)) as usize;
                let produced = analyzer.push_silence(n);
                quiet = produced && analyzer.bands().iter().all(|&b| b == 0.0);
                produced
            } else {
                false
            }
        } else {
            last_data = now;
            quiet = false;
            analyzer.push(&mono)
        };
        last_tick = now;
        if produced {
            let mut slot = lock(&inner.bands);
            for (dst, src) in slot.iter_mut().zip(analyzer.bands()) {
                *dst = quantise(*src);
            }
        }
        if now.duration_since(last_device_check) >= t.device_check {
            last_device_check = now;
            if source.default_changed() {
                return;
            }
        }
    }
}

// --- sample formats -----------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Sample {
    Float32,
    Pcm16,
    Pcm24,
    Pcm32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Format {
    sample: Sample,
    channels: usize,
    rate: u32,
}

impl Format {
    fn bytes_per_sample(&self) -> usize {
        match self.sample {
            Sample::Pcm16 => 2,
            Sample::Pcm24 => 3,
            Sample::Float32 | Sample::Pcm32 => 4,
        }
    }
}

const TAG_PCM: u16 = 1;
const TAG_FLOAT: u16 = 3;
const TAG_EXTENSIBLE: u16 = 0xFFFE;

/// Picks the sample layout from a format tag (and, for the extensible tag, the sub-format's first
/// word, which is the plain tag again) plus the container size in bits.
fn sample_kind(tag: u16, sub_tag: u16, bits: u16) -> Option<Sample> {
    let tag = if tag == TAG_EXTENSIBLE { sub_tag } else { tag };
    match (tag, bits) {
        (TAG_FLOAT, 32) => Some(Sample::Float32),
        (TAG_PCM, 16) => Some(Sample::Pcm16),
        (TAG_PCM, 24) => Some(Sample::Pcm24),
        (TAG_PCM, 32) => Some(Sample::Pcm32),
        _ => None,
    }
}

/// Folds interleaved frames to mono (average of the channels), scaled to -1..1, appended to `out`.
/// A trailing partial frame is ignored.
fn decode_mono(data: &[u8], fmt: &Format, out: &mut Vec<f32>) {
    let bps = fmt.bytes_per_sample();
    let frame = bps * fmt.channels;
    if frame == 0 {
        return;
    }
    let inv = 1.0 / fmt.channels as f32;
    for chunk in data.chunks_exact(frame) {
        let mut sum = 0.0f32;
        for s in chunk.chunks_exact(bps) {
            sum += match fmt.sample {
                Sample::Float32 => f32::from_le_bytes([s[0], s[1], s[2], s[3]]),
                Sample::Pcm16 => f32::from(i16::from_le_bytes([s[0], s[1]])) / 32_768.0,
                Sample::Pcm24 => {
                    let v = i32::from_le_bytes([0, s[0], s[1], s[2]]) >> 8;
                    v as f32 / 8_388_608.0
                }
                Sample::Pcm32 => {
                    i32::from_le_bytes([s[0], s[1], s[2], s[3]]) as f32 / 2_147_483_648.0
                }
            };
        }
        out.push(sum * inv);
    }
}

// --- WASAPI source ------------------------------------------------------------------------------

struct WasapiSource {
    enumerator: IMMDeviceEnumerator,
    device_id: String,
    client: IAudioClient,
    capture: IAudioCaptureClient,
    fmt: Format,
}

fn default_render_id(enumerator: &IMMDeviceEnumerator) -> Result<String, String> {
    // SAFETY: plain COM calls on a live enumerator; the id string is copied and freed right away.
    unsafe {
        let device = enumerator
            .GetDefaultAudioEndpoint(eRender, eConsole)
            .map_err(|e| format!("no default playback device: {e}"))?;
        let raw = device.GetId().map_err(|e| format!("device id: {e}"))?;
        let id = raw.to_string().map_err(|e| format!("device id text: {e}"));
        CoTaskMemFree(Some(raw.as_ptr().cast_const().cast()));
        id
    }
}

/// Opens a shared-mode loopback stream on the default RENDER device (never a capture device).
fn open_default() -> Result<Box<dyn Source>, String> {
    // SAFETY: COM is initialised on this thread (`ComGuard` in `thread_main`). The mix-format
    // pointer returned by GetMixFormat is read before it is freed with CoTaskMemFree, and Initialize
    // copies the format. All interfaces are reference-counted wrappers released on drop.
    unsafe {
        let enumerator: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
                .map_err(|e| format!("MMDeviceEnumerator: {e}"))?;
        let device = enumerator
            .GetDefaultAudioEndpoint(eRender, eConsole)
            .map_err(|e| format!("no default playback device: {e}"))?;
        let id = device.GetId().map_err(|e| format!("device id: {e}"))?;
        let device_id = id.to_string().map_err(|e| format!("device id text: {e}"));
        CoTaskMemFree(Some(id.as_ptr().cast_const().cast()));
        let device_id = device_id?;
        let client: IAudioClient = device
            .Activate(CLSCTX_ALL, None)
            .map_err(|e| format!("IAudioClient: {e}"))?;
        let mix = client
            .GetMixFormat()
            .map_err(|e| format!("GetMixFormat: {e}"))?;
        let parsed = parse_format(mix);
        let init = parsed.as_ref().map_or(Ok(()), |_| {
            client.Initialize(
                AUDCLNT_SHAREMODE_SHARED,
                AUDCLNT_STREAMFLAGS_LOOPBACK,
                2_000_000, // 200 ms buffer in 100 ns units
                0,
                mix,
                None,
            )
        });
        CoTaskMemFree(Some(mix.cast_const().cast()));
        let fmt = parsed?;
        init.map_err(|e| format!("Initialize(loopback): {e}"))?;
        let capture: IAudioCaptureClient = client
            .GetService()
            .map_err(|e| format!("IAudioCaptureClient: {e}"))?;
        client.Start().map_err(|e| format!("Start: {e}"))?;
        Ok(Box::new(WasapiSource {
            enumerator,
            device_id,
            client,
            capture,
            fmt,
        }))
    }
}

/// The plain format tag a KSDATAFORMAT_SUBTYPE GUID stands for: the whole GUID must be the standard
/// base `{tag-0000-0010-8000-00AA00389B71}` (not only its first word), otherwise 0 (unknown).
fn subformat_tag(data1: u32, data2: u16, data3: u16, data4: [u8; 8]) -> u16 {
    const BASE_TAIL: [u8; 8] = [0x80, 0x00, 0x00, 0xAA, 0x00, 0x38, 0x9B, 0x71];
    if data2 == 0 && data3 == 0x0010 && data4 == BASE_TAIL {
        u16::try_from(data1).unwrap_or(0)
    } else {
        0
    }
}

/// Reads the layout out of a WAVEFORMATEX(-EXTENSIBLE) the audio engine returned.
///
/// # Safety
/// `mix` must point to a valid format block as returned by `IAudioClient::GetMixFormat`.
unsafe fn parse_format(mix: *const WAVEFORMATEX) -> Result<Format, String> {
    // SAFETY: the caller guarantees a valid block; WAVEFORMATEX is packed, hence the unaligned read.
    let head = unsafe { std::ptr::read_unaligned(mix) };
    let (tag, channels, rate, bits, cb) = (
        head.wFormatTag,
        head.nChannels,
        head.nSamplesPerSec,
        head.wBitsPerSample,
        head.cbSize,
    );
    let sub_tag = if tag == TAG_EXTENSIBLE && cb >= 22 {
        // SAFETY: cbSize >= 22 means the extensible tail is present.
        let ext = unsafe { std::ptr::read_unaligned(mix.cast::<WAVEFORMATEXTENSIBLE>()) };
        let sub = ext.SubFormat;
        subformat_tag(sub.data1, sub.data2, sub.data3, sub.data4)
    } else {
        0
    };
    let sample = sample_kind(tag, sub_tag, bits)
        .ok_or_else(|| format!("unsupported mix format (tag {tag:#x}, {bits} bits)"))?;
    if channels == 0 || channels > 32 || !(8_000..=400_000).contains(&rate) {
        return Err(format!("unsupported mix format ({channels} ch, {rate} Hz)"));
    }
    Ok(Format {
        sample,
        channels: usize::from(channels),
        rate,
    })
}

impl Source for WasapiSource {
    fn rate(&self) -> u32 {
        self.fmt.rate
    }

    fn read(&mut self, out: &mut Vec<f32>) -> Result<(), String> {
        // At most this many packets per call, so a flood can never keep the thread in this loop.
        for _ in 0..64 {
            // SAFETY: `capture` is a live interface on this thread. GetBuffer hands out a pointer
            // to `frames` frames that stays valid until ReleaseBuffer; it is read (copied into
            // `out`) before that call and not kept.
            unsafe {
                let packet = self
                    .capture
                    .GetNextPacketSize()
                    .map_err(|e| format!("GetNextPacketSize: {e}"))?;
                if packet == 0 {
                    return Ok(());
                }
                let mut data: *mut u8 = std::ptr::null_mut();
                let mut frames = 0u32;
                let mut flags = 0u32;
                self.capture
                    .GetBuffer(&mut data, &mut frames, &mut flags, None, None)
                    .map_err(|e| format!("GetBuffer: {e}"))?;
                let count = frames as usize;
                const SILENT: u32 = 2; // AUDCLNT_BUFFERFLAGS_SILENT: the data is not to be read
                if flags & SILENT != 0 || data.is_null() {
                    out.resize(out.len() + count, 0.0);
                } else {
                    let bytes = count * self.fmt.bytes_per_sample() * self.fmt.channels;
                    decode_mono(std::slice::from_raw_parts(data, bytes), &self.fmt, out);
                }
                self.capture
                    .ReleaseBuffer(frames)
                    .map_err(|e| format!("ReleaseBuffer: {e}"))?;
            }
        }
        Ok(())
    }

    fn default_changed(&mut self) -> bool {
        default_render_id(&self.enumerator).map_or(true, |id| id != self.device_id)
    }
}

impl Drop for WasapiSource {
    fn drop(&mut self) {
        // SAFETY: the client is live; a failed Stop on a vanished device is irrelevant.
        let _ = unsafe { self.client.Stop() };
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;

    const FAST: Timing = Timing {
        poll: Duration::from_millis(2),
        idle_stop: Duration::from_millis(150),
        backoff_base: Duration::from_millis(40),
        backoff_max: Duration::from_millis(160),
        silence_after: Duration::from_millis(30),
        device_check: Duration::from_millis(20),
        stable_after: Duration::from_millis(500),
        panic_cooldown: Duration::from_millis(300),
    };

    /// A fake device: a 1 kHz tone (or silence) produced in real time.
    struct Fake {
        tone: bool,
        last: Instant,
        phase: f32,
        reads_left: Option<u32>,
        changed: Arc<AtomicBool>,
    }

    impl Source for Fake {
        fn rate(&self) -> u32 {
            48_000
        }
        fn read(&mut self, out: &mut Vec<f32>) -> Result<(), String> {
            if let Some(n) = self.reads_left.as_mut() {
                if *n == 0 {
                    return Err("device lost".into());
                }
                *n -= 1;
            }
            let now = Instant::now();
            let n = (now.duration_since(self.last).as_secs_f64() * 48_000.0) as usize;
            self.last = now;
            if self.tone {
                for _ in 0..n {
                    out.push(0.5 * self.phase.sin());
                    self.phase += 2.0 * std::f32::consts::PI * 1_000.0 / 48_000.0;
                }
            }
            Ok(())
        }
        fn default_changed(&mut self) -> bool {
            self.changed.load(Ordering::SeqCst)
        }
    }

    fn fake_opener(tone: bool, reads: Option<u32>, opens: Arc<AtomicUsize>) -> Box<Opener> {
        Box::new(move || {
            opens.fetch_add(1, Ordering::SeqCst);
            Ok(Box::new(Fake {
                tone,
                last: Instant::now(),
                phase: 0.0,
                reads_left: reads,
                changed: Arc::new(AtomicBool::new(false)),
            }) as Box<dyn Source>)
        })
    }

    fn wait(timeout: Duration, mut pred: impl FnMut() -> bool) -> bool {
        let end = Instant::now() + timeout;
        while Instant::now() < end {
            if pred() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        pred()
    }

    #[test]
    fn disabled_never_starts_and_reports_no_bands() {
        let lb = Loopback::new(false);
        lb.touch();
        assert!(!lb.is_running());
        assert!(!lb.enabled());
        assert!(lb.bands().is_none());
    }

    #[test]
    fn starts_on_touch_publishes_bands_and_stops_when_idle() {
        let opens = Arc::new(AtomicUsize::new(0));
        let lb = Loopback::with(true, FAST, fake_opener(true, None, Arc::clone(&opens)));
        assert!(lb.bands().is_none());
        lb.touch();
        assert!(lb.is_running());
        let lit = wait(Duration::from_secs(3), || {
            lb.touch();
            lb.bands().is_some_and(|b| b.iter().any(|&v| v > 100))
        });
        assert!(lit, "a 1 kHz tone must light a band");
        // Stop asking: the thread ends and the bands go away.
        assert!(wait(Duration::from_secs(3), || !lb.is_running()));
        assert!(lb.bands().is_none());
        // A later request starts it again.
        lb.touch();
        assert!(wait(Duration::from_secs(3), || lb.bands().is_some()));
        assert!(opens.load(Ordering::SeqCst) >= 2);
    }

    #[test]
    fn silence_keeps_the_stream_open_with_zero_bands() {
        let lb = Loopback::with(
            true,
            FAST,
            fake_opener(false, None, Arc::new(AtomicUsize::new(0))),
        );
        let ok = wait(Duration::from_secs(3), || {
            lb.touch();
            lb.bands().is_some_and(|b| b.iter().all(|&v| v == 0))
        });
        assert!(ok);
    }

    #[test]
    fn bands_decay_to_zero_when_the_sound_stops() {
        // A tone for 40 reads, then nothing arrives (silence): the bands must fall back to zero.
        struct Fading(Fake, u32);
        impl Source for Fading {
            fn rate(&self) -> u32 {
                48_000
            }
            fn read(&mut self, out: &mut Vec<f32>) -> Result<(), String> {
                if self.1 == 0 {
                    self.0.tone = false;
                } else {
                    self.1 -= 1;
                }
                self.0.read(out)
            }
            fn default_changed(&mut self) -> bool {
                false
            }
        }
        let lb = Loopback::with(
            true,
            FAST,
            Box::new(|| {
                Ok(Box::new(Fading(
                    Fake {
                        tone: true,
                        last: Instant::now(),
                        phase: 0.0,
                        reads_left: None,
                        changed: Arc::new(AtomicBool::new(false)),
                    },
                    60,
                )) as Box<dyn Source>)
            }),
        );
        let lit = wait(Duration::from_secs(3), || {
            lb.touch();
            lb.bands().is_some_and(|b| b.iter().any(|&v| v > 100))
        });
        assert!(lit);
        let dark = wait(Duration::from_secs(3), || {
            lb.touch();
            lb.bands().is_some_and(|b| b.iter().all(|&v| v == 0))
        });
        assert!(dark, "bands must decay to 0, not freeze");
    }

    #[test]
    fn a_missing_device_backs_off_and_never_panics() {
        let tries = Arc::new(AtomicUsize::new(0));
        let t = Arc::clone(&tries);
        let lb = Loopback::with(
            true,
            FAST,
            Box::new(move || {
                t.fetch_add(1, Ordering::SeqCst);
                Err("no default playback device".into())
            }),
        );
        let end = Instant::now() + Duration::from_millis(600);
        while Instant::now() < end {
            lb.touch();
            assert!(lb.bands().is_none());
            std::thread::sleep(Duration::from_millis(10));
        }
        let n = tries.load(Ordering::SeqCst);
        // 40, 80, 160, 160... ms apart: about 6 tries in 600 ms, far from a busy loop.
        assert!((2..=10).contains(&n), "{n} attempts");
        assert!(lb.is_running());
    }

    #[test]
    fn a_lost_stream_is_reopened() {
        let opens = Arc::new(AtomicUsize::new(0));
        let lb = Loopback::with(true, FAST, fake_opener(true, Some(5), Arc::clone(&opens)));
        let reopened = wait(Duration::from_secs(5), || {
            lb.touch();
            opens.load(Ordering::SeqCst) >= 3
        });
        assert!(reopened, "{} opens", opens.load(Ordering::SeqCst));
    }

    #[test]
    fn a_switched_default_device_reopens_the_stream() {
        let opens = Arc::new(AtomicUsize::new(0));
        let o = Arc::clone(&opens);
        let lb = Loopback::with(
            true,
            FAST,
            Box::new(move || {
                o.fetch_add(1, Ordering::SeqCst);
                // Every stream claims the default device changed right away.
                Ok(Box::new(Fake {
                    tone: false,
                    last: Instant::now(),
                    phase: 0.0,
                    reads_left: None,
                    changed: Arc::new(AtomicBool::new(true)),
                }) as Box<dyn Source>)
            }),
        );
        assert!(wait(Duration::from_secs(5), || {
            lb.touch();
            opens.load(Ordering::SeqCst) >= 3
        }));
    }

    #[test]
    fn backoff_doubles_up_to_the_cap() {
        let t = TIMING;
        assert_eq!(backoff(&t, 1), Duration::from_millis(500));
        assert_eq!(backoff(&t, 2), Duration::from_secs(1));
        assert_eq!(backoff(&t, 3), Duration::from_secs(2));
        assert_eq!(backoff(&t, 4), Duration::from_secs(4));
        assert_eq!(backoff(&t, 5), Duration::from_secs(5));
        assert_eq!(backoff(&t, 1000), Duration::from_secs(5));
    }

    #[test]
    fn format_tags_map_to_layouts() {
        assert_eq!(sample_kind(TAG_FLOAT, 0, 32), Some(Sample::Float32));
        assert_eq!(
            sample_kind(TAG_EXTENSIBLE, TAG_FLOAT, 32),
            Some(Sample::Float32)
        );
        assert_eq!(
            sample_kind(TAG_EXTENSIBLE, TAG_PCM, 24),
            Some(Sample::Pcm24)
        );
        assert_eq!(sample_kind(TAG_PCM, 0, 16), Some(Sample::Pcm16));
        assert_eq!(sample_kind(TAG_PCM, 0, 32), Some(Sample::Pcm32));
        assert_eq!(sample_kind(TAG_PCM, 0, 8), None);
        assert_eq!(sample_kind(TAG_FLOAT, 0, 64), None);
        assert_eq!(sample_kind(7, 0, 16), None);
    }

    fn fmt(sample: Sample, channels: usize) -> Format {
        Format {
            sample,
            channels,
            rate: 48_000,
        }
    }

    #[test]
    fn decodes_and_folds_to_mono() {
        let mut out = Vec::new();
        // float stereo: (1.0, 0.0) and (-0.5, -0.5)
        let mut bytes = Vec::new();
        for v in [1.0f32, 0.0, -0.5, -0.5] {
            bytes.extend(v.to_le_bytes());
        }
        decode_mono(&bytes, &fmt(Sample::Float32, 2), &mut out);
        assert_eq!(out, vec![0.5, -0.5]);

        out.clear();
        let mut bytes = Vec::new();
        for v in [i16::MAX, i16::MIN] {
            bytes.extend(v.to_le_bytes());
        }
        decode_mono(&bytes, &fmt(Sample::Pcm16, 1), &mut out);
        assert!((out[0] - 1.0).abs() < 1e-3 && (out[1] + 1.0).abs() < 1e-6);

        out.clear();
        // 24-bit: +full scale-ish and -half
        decode_mono(
            &[0xFF, 0xFF, 0x7F, 0x00, 0x00, 0xC0],
            &fmt(Sample::Pcm24, 1),
            &mut out,
        );
        assert!((out[0] - 1.0).abs() < 1e-3 && (out[1] + 0.5).abs() < 1e-6);

        out.clear();
        let mut bytes = Vec::new();
        bytes.extend(i32::MIN.to_le_bytes());
        decode_mono(&bytes, &fmt(Sample::Pcm32, 1), &mut out);
        assert_eq!(out, vec![-1.0]);
    }

    #[test]
    fn a_partial_trailing_frame_is_ignored() {
        let mut out = Vec::new();
        decode_mono(&[0u8; 7], &fmt(Sample::Pcm16, 2), &mut out);
        assert_eq!(out.len(), 1);
        decode_mono(&[0u8; 8], &fmt(Sample::Float32, 0), &mut out);
        assert_eq!(out.len(), 1);
    }

    fn tone_source() -> Box<dyn Source> {
        Box::new(Fake {
            tone: true,
            last: Instant::now(),
            phase: 0.0,
            reads_left: None,
            changed: Arc::new(AtomicBool::new(false)),
        })
    }

    #[test]
    fn a_panicking_thread_is_restarted_only_after_the_cooldown() {
        let opens = Arc::new(AtomicUsize::new(0));
        let o = Arc::clone(&opens);
        let lb = Loopback::with(
            true,
            FAST,
            Box::new(move || {
                assert!(
                    o.fetch_add(1, Ordering::SeqCst) != 0,
                    "boom: first open panics"
                );
                Ok(tone_source())
            }),
        );
        lb.touch();
        assert!(
            wait(Duration::from_secs(3), || !lb.is_running()),
            "thread died"
        );
        assert!(lb.bands().is_none());
        lb.touch(); // inside the cooldown: refused
        assert!(!lb.is_running());
        assert_eq!(
            opens.load(Ordering::SeqCst),
            1,
            "no respawn during the cooldown"
        );
        std::thread::sleep(Duration::from_millis(350));
        assert!(wait(Duration::from_secs(3), || {
            lb.touch();
            lb.bands().is_some()
        }));
        assert_eq!(opens.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn touch_and_idle_stop_cycles_always_restart_the_thread() {
        let lb = Loopback::with(true, FAST, Box::new(|| Ok(tone_source())));
        for i in 0..60u64 {
            // Sometimes before the idle stop, sometimes right at it.
            std::thread::sleep(Duration::from_micros(5_000 + (i % 13) * 13_000));
            lb.touch();
            assert!(
                wait(Duration::from_secs(3), || {
                    lb.touch();
                    lb.bands().is_some()
                }),
                "cycle {i}: the thread did not (re)start"
            );
        }
    }

    #[test]
    fn the_full_subformat_guid_decides_not_only_its_first_word() {
        const TAIL: [u8; 8] = [0x80, 0x00, 0x00, 0xAA, 0x00, 0x38, 0x9B, 0x71];
        assert_eq!(subformat_tag(3, 0, 0x10, TAIL), TAG_FLOAT);
        assert_eq!(subformat_tag(1, 0, 0x10, TAIL), TAG_PCM);
        assert_eq!(
            subformat_tag(3, 1, 0x10, TAIL),
            0,
            "foreign GUID, same first word"
        );
        assert_eq!(subformat_tag(3, 0, 0x10, [0; 8]), 0);
        assert_eq!(
            subformat_tag(0x1_0003, 0, 0x10, TAIL),
            0,
            "first word too large"
        );
    }

    #[test]
    fn parse_format_reads_a_synthetic_extensible_block() {
        use windows::core::GUID;
        let tail = [0x80, 0x00, 0x00, 0xAA, 0x00, 0x38, 0x9B, 0x71];
        // SAFETY: an all-zero WAVEFORMATEXTENSIBLE is a valid (if meaningless) value; the fields
        // are then filled in the way the audio engine would fill them.
        let mut ext: WAVEFORMATEXTENSIBLE = unsafe { std::mem::zeroed() };
        ext.Format.wFormatTag = TAG_EXTENSIBLE;
        ext.Format.nChannels = 6;
        ext.Format.nSamplesPerSec = 48_000;
        ext.Format.wBitsPerSample = 32;
        ext.Format.cbSize = 22;
        ext.SubFormat = GUID::from_values(3, 0, 0x10, tail);
        let parse = |e: &WAVEFORMATEXTENSIBLE| {
            // SAFETY: the reference points to a complete extensible block (cbSize says whether the
            // tail counts), valid for the whole call.
            unsafe { parse_format(std::ptr::from_ref(e).cast::<WAVEFORMATEX>()) }
        };
        assert_eq!(
            parse(&ext),
            Ok(Format {
                sample: Sample::Float32,
                channels: 6,
                rate: 48_000
            })
        );
        // 24-bit PCM, and a foreign sub-format GUID is refused.
        ext.Format.wBitsPerSample = 24;
        ext.SubFormat = GUID::from_values(1, 0, 0x10, tail);
        assert_eq!(parse(&ext).map(|f| f.sample), Ok(Sample::Pcm24));
        ext.SubFormat = GUID::from_values(1, 7, 0x10, tail);
        assert!(parse(&ext).is_err());
        // Plain WAVEFORMATEX without the extensible tail.
        ext.Format.wFormatTag = TAG_PCM;
        ext.Format.nChannels = 2;
        ext.Format.wBitsPerSample = 16;
        ext.Format.cbSize = 0;
        assert_eq!(
            parse(&ext).map(|f| (f.sample, f.channels)),
            Ok((Sample::Pcm16, 2))
        );
        // Out-of-range rate.
        ext.Format.nSamplesPerSec = 1;
        assert!(parse(&ext).is_err());
    }

    /// The real device path, if the machine has one: either a stream opens or the error is plain
    /// text. Plays nothing and opens no capture endpoint.
    #[test]
    fn the_real_default_device_opens_or_fails_cleanly() {
        let _com = ComGuard::new();
        match open_default() {
            Ok(mut src) => {
                let mut buf = Vec::new();
                for _ in 0..5 {
                    assert!(src.read(&mut buf).is_ok());
                    std::thread::sleep(Duration::from_millis(10));
                }
                assert!(src.rate() >= 8_000);
                assert!(buf.iter().all(|v| v.is_finite()));
                // The default device may legitimately switch while the test runs: not asserted.
                let _ = src.default_changed();
            }
            Err(e) => assert!(!e.is_empty()),
        }
    }
}

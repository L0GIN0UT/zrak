//! Typing activity: how many keys were pressed, never which ones.
//!
//! WHAT IS OBSERVED: every 20 ms (50 Hz), while the page is drawing frames, the poller asks Windows
//! whether each typing key is down right now (`GetAsyncKeyState`, one yes/no per key). No hook is
//! installed (`SetWindowsHookEx` is not used), no message or text is received, and nothing is ever
//! synthesised.
//!
//! COUNTED key groups (a fixed list of code ranges, `TYPING_RANGES`): Backspace, Tab, Enter, Space,
//! digits 0-9, letters A-Z, the numpad (digits, operators, decimal), and the punctuation / OEM keys
//! (`; = , - . /` and the backtick, `[ \ ] '`, plus the extra key on 102-key layouts).
//! IGNORED (never read): mouse buttons, Shift / Ctrl / Alt (also left / right), Windows keys, Caps /
//! Num / Scroll Lock, arrows, Home / End / Page keys, Insert / Delete, Escape, function keys,
//! media / browser keys, Print Screen, Pause, the application key and everything else.
//! A modifier or navigation key alone therefore never counts.
//!
//! WHAT IS KEPT: (1) one 256-bit "was down at the previous poll" set, local to the poller thread,
//! overwritten every poll and dropped when the thread stops; it exists only to tell a new
//! down-transition from a held key (auto-repeat does not count); (2) one `u64` counter of
//! down-transitions. Only the counter leaves this module. Which key was pressed is reduced to
//! "one more press" in the same expression that sees it: no key code is stored in a buffer, logged,
//! returned, hashed, compared with a list of meanings, written to disk or sent anywhere. There is no
//! telemetry.
//!
//! The poller runs only while the page keeps asking for samples (it stops about a second after the
//! last request, e.g. when the window is minimised or covered) and not at all with `--no-keys`.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use windows::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;

/// Poll period: 50 Hz. A key tap lasts well over 20 ms, so a tap is seen by at least one poll.
const POLL_INTERVAL: Duration = Duration::from_millis(20);
/// The poller stops when nobody has asked for a sample for this long.
const IDLE_STOP: Duration = Duration::from_secs(1);

/// One bit per virtual-key code 0..=255.
type KeySet = [u64; 4];

/// Inclusive virtual-key ranges that count as typing (see the module comment for the groups).
const TYPING_RANGES: [(usize, usize); 10] = [
    (0x08, 0x09), // Backspace, Tab
    (0x0D, 0x0D), // Enter
    (0x20, 0x20), // Space
    (0x30, 0x39), // digits
    (0x41, 0x5A), // letters
    (0x60, 0x6F), // numpad digits and operators
    (0xBA, 0xC0), // ; = , - . / `
    (0xDB, 0xDF), // [ \ ] ' and the OEM extras
    (0xE2, 0xE2), // extra key on 102-key layouts
    (0xE5, 0xE5), // IME process key: typing through an input method
];

const fn counts_as_typing(vk: usize) -> bool {
    let mut i = 0;
    while i < TYPING_RANGES.len() {
        if vk >= TYPING_RANGES[i].0 && vk <= TYPING_RANGES[i].1 {
            return true;
        }
        i += 1;
    }
    false
}

const fn typing_mask() -> KeySet {
    let mut mask = [0u64; 4];
    let mut vk = 0;
    while vk < 256 {
        if counts_as_typing(vk) {
            mask[vk / 64] |= 1 << (vk % 64);
        }
        vk += 1;
    }
    mask
}

const TYPING: KeySet = typing_mask();

/// Which counted keys `is_down` reports as down. Only the set is returned, never a list of codes;
/// the other keys are not visited at all.
fn read_down(is_down: &dyn Fn(usize) -> bool) -> KeySet {
    let mut set = [0u64; 4];
    for (first, last) in TYPING_RANGES {
        for vk in first..=last {
            if is_down(vk) {
                set[vk / 64] |= 1 << (vk % 64);
            }
        }
    }
    set
}

/// Number of keys that are down in `now` and were not in `prev` (up -> down transitions).
fn new_presses(prev: &KeySet, now: &KeySet) -> u32 {
    (0..4)
        .map(|i| (now[i] & !prev[i] & TYPING[i]).count_ones())
        .sum()
}

fn system_is_down(vk: usize) -> bool {
    // SAFETY: GetAsyncKeyState takes a plain virtual-key code and has no preconditions. Only the
    // high bit (down now) of the result is used.
    #[allow(clippy::cast_possible_truncation, clippy::cast_possible_wrap)]
    let state = unsafe { GetAsyncKeyState(vk as i32) };
    state < 0
}

type DownFn = dyn Fn(usize) -> bool + Send + Sync;

struct Inner {
    enabled: bool,
    presses: AtomicU64,
    polling: AtomicBool,
    /// Milliseconds since `origin` of the last `touch`.
    last_touch_ms: AtomicU64,
    origin: Instant,
    interval: Duration,
    idle_stop: Duration,
    is_down: Box<DownFn>,
}

impl Inner {
    fn now_ms(&self) -> u64 {
        u64::try_from(self.origin.elapsed().as_millis()).unwrap_or(u64::MAX)
    }

    fn idle(&self) -> bool {
        let idle_ms = self
            .now_ms()
            .saturating_sub(self.last_touch_ms.load(Ordering::SeqCst));
        idle_ms >= u64::try_from(self.idle_stop.as_millis()).unwrap_or(u64::MAX)
    }
}

/// Shared press counter plus the lazily started poller thread.
#[derive(Clone)]
pub struct KeyCounter(Arc<Inner>);

impl KeyCounter {
    pub fn new(enabled: bool) -> Self {
        Self::with(enabled, POLL_INTERVAL, IDLE_STOP, Box::new(system_is_down))
    }

    fn with(enabled: bool, interval: Duration, idle_stop: Duration, is_down: Box<DownFn>) -> Self {
        Self(Arc::new(Inner {
            enabled,
            presses: AtomicU64::new(0),
            polling: AtomicBool::new(false),
            last_touch_ms: AtomicU64::new(0),
            origin: Instant::now(),
            interval,
            idle_stop,
            is_down,
        }))
    }

    /// Whether key counting is on at all (`--no-keys` turns it off).
    #[cfg_attr(not(feature = "spike"), allow(dead_code))]
    pub fn enabled(&self) -> bool {
        self.0.enabled
    }

    /// Key presses counted so far (monotonic). Always 0 when disabled.
    pub fn presses(&self) -> u64 {
        self.0.presses.load(Ordering::Relaxed)
    }

    /// Whether the poller thread is running right now.
    #[cfg_attr(not(feature = "spike"), allow(dead_code))]
    pub fn is_polling(&self) -> bool {
        self.0.polling.load(Ordering::SeqCst)
    }

    /// Called by every sample request: marks the page as alive and starts the poller if needed.
    ///
    /// The stop / restart handshake with `poll_loop` is a store-then-load pattern on two flags
    /// (`last_touch_ms`, `polling`) on each side, so every access to them is `SeqCst`: either the
    /// poller sees this touch, or this call sees `polling == false` and starts a new poller.
    pub fn touch(&self) {
        let inner = &self.0;
        if !inner.enabled {
            return;
        }
        inner.last_touch_ms.store(inner.now_ms(), Ordering::SeqCst);
        if !inner.polling.swap(true, Ordering::SeqCst) {
            let shared = Arc::clone(inner);
            let spawned = std::thread::Builder::new()
                .name("key-count".into())
                .spawn(move || poll_loop(&shared));
            if spawned.is_err() {
                inner.polling.store(false, Ordering::SeqCst);
            }
        }
    }
}

/// Clears the `polling` flag if the poller unwinds, so a later `touch` can start a new one.
struct PanicGuard<'a>(&'a Inner);

impl Drop for PanicGuard<'_> {
    fn drop(&mut self) {
        if std::thread::panicking() {
            self.0.polling.store(false, Ordering::SeqCst);
        }
    }
}

fn poll_loop(inner: &Inner) {
    let _guard = PanicGuard(inner);
    // A key already held when polling starts is not a new press.
    let mut prev = read_down(&inner.is_down);
    loop {
        std::thread::sleep(inner.interval);
        let now = read_down(&inner.is_down);
        let n = new_presses(&prev, &now);
        prev = now;
        if n > 0 {
            inner.presses.fetch_add(u64::from(n), Ordering::Relaxed);
        }
        if inner.idle() {
            inner.polling.store(false, Ordering::SeqCst);
            // A request may have arrived between the check and the store: take the thread back
            // unless a newer poller has already been started for it.
            if inner.idle() || inner.polling.swap(true, Ordering::SeqCst) {
                return;
            }
            prev = read_down(&inner.is_down);
        }
    }
}

/// Average cost of one poll over `rounds` polls (selftest: the poller's CPU price).
#[cfg(feature = "spike")]
pub fn poll_cost(rounds: u32) -> Duration {
    let start = Instant::now();
    for _ in 0..rounds {
        std::hint::black_box(read_down(&system_is_down));
    }
    start.elapsed() / rounds.max(1)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn set_of(vks: &[usize]) -> KeySet {
        read_down(&|vk| vks.contains(&vk))
    }

    #[test]
    fn counts_only_up_to_down_transitions() {
        let none = set_of(&[]);
        let a = set_of(&[0x41]);
        assert_eq!(new_presses(&none, &a), 1);
        // held: auto-repeat polls see the same key down again
        assert_eq!(new_presses(&a, &a), 0);
        // release is not a press
        assert_eq!(new_presses(&a, &none), 0);
        // press again after release
        assert_eq!(new_presses(&none, &a), 1);
    }

    #[test]
    fn a_second_key_while_one_is_held_counts_once() {
        let a = set_of(&[0x41]);
        let ab = set_of(&[0x41, 0x42]);
        assert_eq!(new_presses(&a, &ab), 1);
        // two keys landing in the same poll count as two
        assert_eq!(new_presses(&set_of(&[]), &ab), 2);
    }

    #[test]
    fn mouse_buttons_and_modifiers_never_count() {
        for vk in [
            1, 2, 4, 5, 6, 0x10, 0x11, 0x12, 0x14, 0x5B, 0x5C, 0x90, 0x91, 0xA0, 0xA1, 0xA2, 0xA3,
            0xA4, 0xA5, // modifiers, locks, mouse
            0x1B, 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2C, 0x2D,
            0x2E, // nav, Esc
            0x5D, 0x70, 0x7B, 0x87, 0xA6, 0xAD, 0xB0, 0xB3, // app, F-keys, browser, media
        ] {
            assert!(!counts_as_typing(vk), "vk {vk:#x} must not count");
            assert_eq!(new_presses(&set_of(&[]), &set_of(&[vk])), 0);
        }
        // everything held at once still only counts the typing keys
        let all = read_down(&|_| true);
        let typing = (0..256).filter(|&vk| counts_as_typing(vk)).count();
        assert_eq!(new_presses(&[0; 4], &all) as usize, typing);
        // 2 + 1 + 1 + 10 + 26 + 16 + 7 + 5 + 1 + 1
        assert_eq!(typing, 70);
    }

    #[test]
    fn ordinary_keys_count() {
        for vk in [
            0x08, 0x09, 0x0D, 0x20, 0x30, 0x41, 0x5A, 0x60, 0x6F, 0xBA, 0xC0, 0xDB, 0xDE, 0xE2,
        ] {
            assert!(counts_as_typing(vk), "vk {vk:#x} must count");
        }
        assert!(!counts_as_typing(0));
        assert!(!counts_as_typing(0x70)); // function keys are not typing
        assert!(!counts_as_typing(0xFF));
        assert!(!counts_as_typing(256));
    }

    #[test]
    fn a_disabled_counter_never_starts_a_poller() {
        let keys = KeyCounter::new(false);
        keys.touch();
        assert!(!keys.is_polling());
        assert!(!keys.enabled());
        assert_eq!(keys.presses(), 0);
    }

    #[test]
    fn the_poller_starts_on_touch_and_stops_when_idle() {
        let keys = KeyCounter::with(
            true,
            Duration::from_millis(5),
            Duration::from_millis(100),
            Box::new(|_| false),
        );
        assert!(!keys.is_polling());
        keys.touch();
        assert!(keys.is_polling());
        let deadline = Instant::now() + Duration::from_secs(5);
        while keys.is_polling() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(50));
        }
        assert!(!keys.is_polling(), "the poller must stop without requests");
    }

    #[test]
    fn touch_and_idle_stop_cycles_always_restart_the_poller() {
        // A fake keyboard: one key that the test presses and releases. Every cycle must find a
        // live poller after the touch, however close the touch lands to the idle stop.
        let down = Arc::new(AtomicBool::new(false));
        let d = Arc::clone(&down);
        let keys = KeyCounter::with(
            true,
            Duration::from_millis(1),
            Duration::from_millis(20),
            Box::new(move |vk| vk == 0x41 && d.load(Ordering::SeqCst)),
        );
        for i in 0..150u64 {
            // Wait a varying time: sometimes before the idle stop, sometimes right at it.
            std::thread::sleep(Duration::from_micros(2_000 + (i % 11) * 2_500));
            keys.touch();
            // Let the (re)started poller take its baseline before the key goes down.
            std::thread::sleep(Duration::from_millis(3));
            let before = keys.presses();
            // Tap the key until the poller counts it. A key already down when a poller (re)starts
            // is a baseline, not a press, so the first tap may be missed; the poller must be alive.
            let deadline = Instant::now() + Duration::from_secs(2);
            while keys.presses() == before && Instant::now() < deadline {
                down.store(true, Ordering::SeqCst);
                std::thread::sleep(Duration::from_millis(4));
                down.store(false, Ordering::SeqCst);
                std::thread::sleep(Duration::from_millis(2));
                keys.touch();
                std::thread::sleep(Duration::from_millis(3));
            }
            assert!(
                keys.presses() > before,
                "cycle {i}: the poller did not restart"
            );
            std::thread::sleep(Duration::from_millis(3));
        }
    }

    #[test]
    fn a_panicking_poller_clears_the_polling_flag() {
        let keys = KeyCounter::with(
            true,
            Duration::from_millis(1),
            Duration::from_millis(50),
            Box::new(|vk| {
                // the initial read is clean; the first later read panics
                assert!(
                    vk != 0x41 || !PANIC_NOW.load(Ordering::SeqCst),
                    "poller test panic"
                );
                false
            }),
        );
        PANIC_NOW.store(false, Ordering::SeqCst);
        keys.touch();
        PANIC_NOW.store(true, Ordering::SeqCst);
        let deadline = Instant::now() + Duration::from_secs(2);
        while keys.is_polling() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(5));
        }
        PANIC_NOW.store(false, Ordering::SeqCst);
        assert!(!keys.is_polling(), "the flag must be cleared after a panic");
        keys.touch();
        assert!(keys.is_polling(), "a later touch starts a new poller");
    }

    static PANIC_NOW: AtomicBool = AtomicBool::new(false);
}

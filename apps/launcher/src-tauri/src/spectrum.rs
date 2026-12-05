//! Spectrum analysis of the system output mix: a radix-2 FFT, a Hann window and a reduction to
//! [`BANDS`] log-spaced bands scaled to 0..1 by loudness. Pure maths on plain `f32` buffers: no
//! device, no thread, no I/O. The audio itself lives only in the caller's buffers; what leaves
//! [`Analyzer`] is the band vector.

use std::f32::consts::PI;

/// Number of bands handed to the page (the theme contract's `AUDIO_BANDS`).
pub const BANDS: usize = 32;
/// Lowest and highest band edge in Hz.
pub const LOW_HZ: f32 = 40.0;
pub const HIGH_HZ: f32 = 16_000.0;
/// A band at or below this level (dBFS) reads 0, at or above `DB_CEIL` reads 1.
pub const DB_FLOOR: f32 = -70.0;
pub const DB_CEIL: f32 = -10.0;
/// Highs carry less energy than lows in music: above `TILT_REF_HZ` each octave gets this many dB
/// of boost so that the right half of the spectrum is not always dark.
pub const TILT_DB_PER_OCTAVE: f32 = 3.0;
pub const TILT_REF_HZ: f32 = 250.0;

/// FFT length for a device rate: 2048 up to 48 kHz, doubled while a bin would be wider than ~25 Hz.
pub fn fft_size_for(rate: u32) -> usize {
    let mut n = 2048usize;
    while n < 16_384 && f64::from(rate) / (n as f64) > 25.0 {
        n *= 2;
    }
    n
}

/// In-place complex radix-2 FFT of a fixed power-of-two length with precomputed tables.
pub struct Fft {
    n: usize,
    cos: Vec<f32>,
    sin: Vec<f32>,
    rev: Vec<u32>,
}

impl Fft {
    /// `n` must be a power of two >= 2 (anything else is rounded up to one).
    pub fn new(n: usize) -> Self {
        let n = n.max(2).next_power_of_two();
        let bits = n.trailing_zeros();
        let rev = (0..n)
            .map(|i| u32::try_from(i.reverse_bits() >> (usize::BITS - bits)).unwrap_or(0))
            .collect();
        let (cos, sin) = (0..n / 2)
            .map(|k| {
                let a = -2.0 * PI * (k as f32) / (n as f32);
                (a.cos(), a.sin())
            })
            .unzip();
        Self { n, cos, sin, rev }
    }

    pub fn len(&self) -> usize {
        self.n
    }

    /// Forward transform of `re` + i·`im` (both of length `len()`), in place.
    pub fn forward(&self, re: &mut [f32], im: &mut [f32]) {
        let n = self.n;
        if re.len() != n || im.len() != n {
            return;
        }
        for (i, &r) in self.rev.iter().enumerate() {
            let j = r as usize;
            if j > i {
                re.swap(i, j);
                im.swap(i, j);
            }
        }
        let mut half = 1;
        while half < n {
            let stride = n / (half * 2);
            for start in (0..n).step_by(half * 2) {
                for k in 0..half {
                    let (wr, wi) = (self.cos[k * stride], self.sin[k * stride]);
                    let (a, b) = (start + k, start + k + half);
                    let tr = re[b] * wr - im[b] * wi;
                    let ti = re[b] * wi + im[b] * wr;
                    re[b] = re[a] - tr;
                    im[b] = im[a] - ti;
                    re[a] += tr;
                    im[a] += ti;
                }
            }
            half *= 2;
        }
    }
}

/// Maps a level in dBFS to 0..1 over `DB_FLOOR..DB_CEIL` (non-finite = 0).
pub fn db_to_unit(db: f32) -> f32 {
    if db.is_nan() {
        return 0.0;
    }
    ((db - DB_FLOOR) / (DB_CEIL - DB_FLOOR)).clamp(0.0, 1.0)
}

/// Lower edge (Hz) of band `i`; `band_edge(BANDS)` is the top edge.
pub fn band_edge(i: usize) -> f32 {
    LOW_HZ * (HIGH_HZ / LOW_HZ).powf(i as f32 / BANDS as f32)
}

/// Windowed analysis of a mono stream: feed samples, get a band vector every half window.
pub struct Analyzer {
    rate: u32,
    fft: Fft,
    window: Vec<f32>,
    ring: Vec<f32>,
    write: usize,
    filled: usize,
    since_frame: usize,
    re: Vec<f32>,
    im: Vec<f32>,
    /// Band tilt in dB, precomputed per band.
    tilt: [f32; BANDS],
    bands: [f32; BANDS],
    frames: u64,
}

impl Analyzer {
    pub fn new(rate: u32) -> Self {
        let n = fft_size_for(rate);
        let window = (0..n)
            .map(|i| 0.5 - 0.5 * (2.0 * PI * (i as f32) / (n as f32)).cos())
            .collect();
        let mut tilt = [0.0; BANDS];
        for (i, t) in tilt.iter_mut().enumerate() {
            let centre = (band_edge(i) * band_edge(i + 1)).sqrt();
            *t = TILT_DB_PER_OCTAVE * (centre / TILT_REF_HZ).log2().max(0.0);
        }
        Self {
            rate,
            fft: Fft::new(n),
            window,
            ring: vec![0.0; n],
            write: 0,
            filled: 0,
            since_frame: 0,
            re: vec![0.0; n],
            im: vec![0.0; n],
            tilt,
            bands: [0.0; BANDS],
            frames: 0,
        }
    }

    #[cfg(test)]
    pub fn window_len(&self) -> usize {
        self.fft.len()
    }

    /// Latest band vector, each 0..1.
    pub fn bands(&self) -> &[f32; BANDS] {
        &self.bands
    }

    /// Number of band vectors produced so far.
    #[cfg(test)]
    pub fn frames(&self) -> u64 {
        self.frames
    }

    /// Feeds mono samples; returns true when at least one new band vector was computed.
    pub fn push(&mut self, mono: &[f32]) -> bool {
        let n = self.fft.len();
        let hop = n / 2;
        let mut produced = false;
        for &s in mono {
            self.ring[self.write] = if s.is_finite() { s } else { 0.0 };
            self.write = (self.write + 1) % n;
            self.filled = (self.filled + 1).min(n);
            self.since_frame += 1;
            if self.filled == n && self.since_frame >= hop {
                self.since_frame = 0;
                self.compute();
                produced = true;
            }
        }
        produced
    }

    /// Feeds `count` samples of silence (nothing is playing).
    pub fn push_silence(&mut self, count: usize) -> bool {
        const CHUNK: [f32; 512] = [0.0; 512];
        let mut left = count;
        let mut produced = false;
        while left > 0 {
            let take = left.min(CHUNK.len());
            produced |= self.push(&CHUNK[..take]);
            left -= take;
        }
        produced
    }

    fn compute(&mut self) {
        let n = self.fft.len();
        for i in 0..n {
            self.re[i] = self.ring[(self.write + i) % n] * self.window[i];
            self.im[i] = 0.0;
        }
        self.fft.forward(&mut self.re, &mut self.im);
        // Full-scale sine through a Hann window peaks at N/4: that is 0 dBFS.
        let norm = 4.0 / n as f32;
        let bin_hz = self.rate as f32 / n as f32;
        // Note: at 48 kHz a bin is about 23.4 Hz wide, so the lowest five bands (40..56 Hz) share
        // three bins; adjacent low bands can therefore show the same level. Accepted: the lows of
        // music are broad, and a longer window would make the whole display slower.
        let nyquist_bin = n / 2 - 1;
        let mag = |k: usize| (self.re[k] * self.re[k] + self.im[k] * self.im[k]).sqrt() * norm;
        for b in 0..BANDS {
            let (lo_hz, hi_hz) = (band_edge(b), band_edge(b + 1));
            let first = (lo_hz / bin_hz).ceil() as usize;
            let last = ((hi_hz / bin_hz).floor() as usize).min(nyquist_bin);
            let m = if first > nyquist_bin {
                0.0
            } else if first <= last {
                (first..=last).map(mag).fold(0.0f32, f32::max)
            } else {
                // Narrower than a bin: interpolate the spectrum at the band centre.
                let pos = (lo_hz * hi_hz).sqrt() / bin_hz;
                let i0 = (pos.floor() as usize).min(nyquist_bin);
                let i1 = (i0 + 1).min(nyquist_bin);
                let f = pos - pos.floor();
                mag(i0) * (1.0 - f) + mag(i1) * f
            };
            let db = if m > 1e-9 {
                20.0 * m.log10() + self.tilt[b]
            } else {
                f32::NEG_INFINITY
            };
            self.bands[b] = db_to_unit(db);
        }
        self.frames += 1;
    }
}

/// Quantises a 0..1 level to 0..=255 (non-finite = 0).
pub fn quantise(v: f32) -> u8 {
    if v.is_nan() {
        return 0;
    }
    (v.clamp(0.0, 1.0) * 255.0).round() as u8
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sine(freq: f32, amp: f32, rate: u32, len: usize) -> Vec<f32> {
        (0..len)
            .map(|i| amp * (2.0 * PI * freq * (i as f32) / rate as f32).sin())
            .collect()
    }

    fn analyse(samples: &[f32], rate: u32) -> [f32; BANDS] {
        let mut a = Analyzer::new(rate);
        assert!(a.push(samples));
        *a.bands()
    }

    fn argmax(b: &[f32; BANDS]) -> usize {
        let mut best = 0;
        for i in 0..BANDS {
            if b[i] > b[best] {
                best = i;
            }
        }
        best
    }

    fn band_of(freq: f32) -> usize {
        (0..BANDS)
            .find(|&i| freq >= band_edge(i) && freq < band_edge(i + 1))
            .unwrap_or(BANDS - 1)
    }

    #[test]
    fn fft_finds_the_bin_of_a_sine() {
        let n = 1024;
        let fft = Fft::new(n);
        let mut re: Vec<f32> = (0..n)
            .map(|i| (2.0 * PI * 64.0 * i as f32 / n as f32).sin())
            .collect();
        let mut im = vec![0.0; n];
        fft.forward(&mut re, &mut im);
        let mags: Vec<f32> = (0..n / 2)
            .map(|k| (re[k] * re[k] + im[k] * im[k]).sqrt())
            .collect();
        assert!((mags[64] - n as f32 / 2.0).abs() < 0.5, "{}", mags[64]);
        for (k, m) in mags.iter().enumerate() {
            if k != 64 {
                assert!(*m < 0.01, "bin {k} leaks {m}");
            }
        }
    }

    #[test]
    fn fft_of_an_impulse_is_flat() {
        let n = 256;
        let fft = Fft::new(n);
        let mut re = vec![0.0; n];
        let mut im = vec![0.0; n];
        re[0] = 1.0;
        fft.forward(&mut re, &mut im);
        assert!(re.iter().all(|v| (v - 1.0).abs() < 1e-5));
        assert!(im.iter().all(|v| v.abs() < 1e-5));
    }

    #[test]
    fn fft_ignores_wrong_lengths() {
        let fft = Fft::new(8);
        let mut re = vec![1.0; 4];
        let mut im = vec![0.0; 4];
        fft.forward(&mut re, &mut im);
        assert_eq!(re, vec![1.0; 4]);
    }

    #[test]
    fn window_size_follows_the_device_rate() {
        assert_eq!(fft_size_for(44_100), 2048);
        assert_eq!(fft_size_for(48_000), 2048);
        assert_eq!(fft_size_for(96_000), 4096);
        assert_eq!(fft_size_for(192_000), 8192);
    }

    #[test]
    fn a_sine_lights_its_own_band_at_both_common_rates() {
        for rate in [44_100u32, 48_000, 96_000] {
            for freq in [100.0f32, 440.0, 1_000.0, 4_000.0, 12_000.0] {
                let n = fft_size_for(rate);
                let bands = analyse(&sine(freq, 0.5, rate, n), rate);
                let peak = argmax(&bands);
                let want = band_of(freq);
                assert!(
                    peak.abs_diff(want) <= 1,
                    "{freq} Hz at {rate}: peak band {peak}, expected {want}"
                );
                assert!(bands[peak] > 0.6, "{freq} Hz at {rate}: {}", bands[peak]);
            }
        }
    }

    #[test]
    fn the_lowest_bands_are_found_even_when_they_share_bins() {
        // At 48 kHz one FFT bin is 23.4 Hz wide, so the five lowest bands (40 to about 56 Hz) share
        // only three bins and neighbouring bands can read the same level. A tone must still light
        // the bands around its own frequency, and not a band far away.
        let rate = 48_000;
        let n = fft_size_for(rate);
        for freq in [45.0f32, 52.0, 60.0] {
            let bands = analyse(&sine(freq, 0.5, rate, n), rate);
            let peak = argmax(&bands);
            assert!(
                peak.abs_diff(band_of(freq)) <= 2,
                "{freq} Hz: peak band {peak}, expected near {}",
                band_of(freq)
            );
            assert!(bands[peak] > 0.5, "{freq} Hz: {}", bands[peak]);
            assert!(bands[BANDS - 1] < 0.05, "{freq} Hz leaks into the top band");
        }
    }

    #[test]
    fn levels_follow_the_decibel_scale() {
        // 200 Hz sits below the tilt reference, so the mapping is exactly dBFS -70..-10.
        let rate = 48_000;
        let n = fft_size_for(rate);
        for (amp, want) in [(0.0316f32, 0.667f32), (0.01, 0.5), (0.1, 0.833)] {
            let bands = analyse(&sine(200.0, amp, rate, n), rate);
            let got = bands[argmax(&bands)];
            assert!(
                (got - want).abs() < 0.08,
                "amp {amp}: got {got}, want {want}"
            );
        }
    }

    #[test]
    fn silence_reads_zero_and_a_quiet_sine_below_the_floor_too() {
        let rate = 48_000;
        let n = fft_size_for(rate);
        assert!(analyse(&vec![0.0; n], rate).iter().all(|&v| v == 0.0));
        let quiet = analyse(&sine(1_000.0, 1e-5, rate, n), rate); // about -100 dBFS
        assert!(quiet.iter().all(|&v| v == 0.0));
    }

    #[test]
    fn bands_decay_to_zero_when_silence_is_fed() {
        let rate = 48_000;
        let mut a = Analyzer::new(rate);
        a.push(&sine(1_000.0, 0.5, rate, 4096));
        assert!(a.bands().iter().any(|&v| v > 0.5));
        assert!(a.push_silence(a.window_len() * 2));
        assert!(a.bands().iter().all(|&v| v == 0.0));
    }

    #[test]
    fn output_is_always_finite_and_in_range() {
        let rate = 44_100;
        let n = fft_size_for(rate);
        let mut junk = vec![f32::NAN, f32::INFINITY, -f32::INFINITY, 1e30, -1e30];
        junk.extend(sine(300.0, 4.0, rate, n)); // over full scale
        let bands = analyse(&junk, rate);
        assert!(bands
            .iter()
            .all(|v| v.is_finite() && (0.0..=1.0).contains(v)));
    }

    #[test]
    fn a_frame_is_produced_every_half_window() {
        let rate = 48_000;
        let mut a = Analyzer::new(rate);
        let n = a.window_len();
        assert!(!a.push(&vec![0.1; n - 1]));
        assert!(a.push(&[0.1]));
        assert_eq!(a.frames(), 1);
        assert!(!a.push(&vec![0.1; n / 2 - 1]));
        assert!(a.push(&[0.1]));
        assert_eq!(a.frames(), 2);
    }

    #[test]
    fn music_like_noise_fills_the_range_without_pegging_it() {
        // Deterministic pseudo-noise at -18 dBFS RMS (a loud master): lows must not sit at 1.
        let rate = 48_000;
        let n = fft_size_for(rate);
        let mut x = 0x1234_5678u32;
        let noise: Vec<f32> = (0..n)
            .map(|_| {
                x ^= x << 13;
                x ^= x >> 17;
                x ^= x << 5;
                (x as f32 / u32::MAX as f32 * 2.0 - 1.0) * 0.2
            })
            .collect();
        let bands = analyse(&noise, rate);
        let max = bands.iter().copied().fold(0.0, f32::max);
        let min = bands.iter().copied().fold(1.0, f32::min);
        assert!(max < 1.0 && min > 0.05, "min {min} max {max}");
    }

    #[test]
    fn db_scale_and_quantiser_edges() {
        assert_eq!(db_to_unit(f32::NEG_INFINITY), 0.0);
        assert_eq!(db_to_unit(f32::NAN), 0.0);
        assert_eq!(db_to_unit(-70.0), 0.0);
        assert_eq!(db_to_unit(-10.0), 1.0);
        assert_eq!(db_to_unit(5.0), 1.0);
        assert!((db_to_unit(-40.0) - 0.5).abs() < 1e-6);
        assert_eq!(quantise(f32::NAN), 0);
        assert_eq!(quantise(-1.0), 0);
        assert_eq!(quantise(0.5), 128);
        assert_eq!(quantise(2.0), 255);
    }

    #[test]
    fn band_edges_span_the_requested_range() {
        assert!((band_edge(0) - LOW_HZ).abs() < 1e-3);
        assert!((band_edge(BANDS) - HIGH_HZ).abs() < 1.0);
        assert!((0..BANDS).all(|i| band_edge(i + 1) > band_edge(i)));
    }

    /// Cost of one analysis frame: `cargo test --release spectrum::tests::bench -- --ignored --nocapture`.
    #[test]
    #[ignore = "timing measurement, run on demand"]
    fn bench_frame_cost() {
        for rate in [48_000u32, 96_000] {
            let mut a = Analyzer::new(rate);
            let n = a.window_len();
            let tone = sine(440.0, 0.3, rate, n);
            a.push(&tone);
            let hop = n / 2;
            let rounds = 2_000u64;
            let start = std::time::Instant::now();
            for _ in 0..rounds {
                a.push(std::hint::black_box(&tone[..hop]));
            }
            let per = start.elapsed().as_secs_f64() / rounds as f64;
            let fps = f64::from(rate) / hop as f64;
            println!(
                "rate {rate}: window {n}, {:.1} us per frame, {fps:.1} frames/s, {:.3} % of one core",
                per * 1e6,
                per * fps * 100.0
            );
        }
    }
}

//! Power state for the battery saver and for the `battery` theme input.
//!
//! WHAT IS OBSERVED: `GetSystemPowerStatus`, read every few seconds by the monitor thread (no
//! hook, no notification): whether the PC runs on its battery and the charge in percent. Nothing is
//! stored or sent; the values live in one atomic.

use std::sync::atomic::{AtomicU32, Ordering};
use windows::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};

/// What the system says about power.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PowerState {
    /// The PC has a battery at all (a desktop PC does not).
    pub has_battery: bool,
    /// Running on the battery (not plugged in).
    pub on_battery: bool,
    /// Charge 0..=100, when known.
    pub charge: Option<u8>,
}

impl PowerState {
    pub const NONE: Self = Self {
        has_battery: false,
        on_battery: false,
        charge: None,
    };
}

/// Maps the three raw bytes of `SYSTEM_POWER_STATUS`. `ac`: 0 offline, 1 online, 255 unknown;
/// `flag`: bit 7 (128) = no system battery, 255 = unknown; `percent`: 0..=100 or 255 = unknown. Pure.
pub fn map_status(ac: u8, flag: u8, percent: u8) -> PowerState {
    if flag == 128 || flag == 255 {
        return PowerState::NONE;
    }
    PowerState {
        has_battery: true,
        on_battery: ac == 0,
        charge: (percent <= 100).then_some(percent),
    }
}

/// What the battery saver does right now (also what the pages are told).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Saver {
    /// Previews, theme windows and wallpapers draw at most 30 frames per second.
    pub capped: bool,
    /// Wallpapers are paused because the charge is below the user's limit.
    pub stopped: bool,
    /// The charge while on battery (for the status text); `None` when plugged in or unknown.
    pub charge: Option<u8>,
}

impl Saver {
    pub const OFF: Self = Self {
        capped: false,
        stopped: false,
        charge: None,
    };
}

/// The saver's decision. `stop_below` is a percentage, 0 = never stop. Pure.
pub fn saver(p: PowerState, fps30: bool, stop_below: u32) -> Saver {
    if !p.on_battery {
        return Saver::OFF;
    }
    Saver {
        capped: fps30,
        stopped: stop_below > 0 && p.charge.is_some_and(|c| u32::from(c) < stop_below),
        charge: p.charge,
    }
}

const NO_CHARGE: u32 = 0xFF;
const HAS_BATTERY: u32 = 1 << 8;
const ON_BATTERY: u32 = 1 << 9;

fn pack(p: PowerState) -> u32 {
    let mut v = p.charge.map_or(NO_CHARGE, u32::from);
    if p.has_battery {
        v |= HAS_BATTERY;
    }
    if p.on_battery {
        v |= ON_BATTERY;
    }
    v
}

fn unpack(v: u32) -> PowerState {
    PowerState {
        has_battery: v & HAS_BATTERY != 0,
        on_battery: v & ON_BATTERY != 0,
        charge: u8::try_from(v & 0xFF).ok().filter(|c| *c <= 100),
    }
}

static CURRENT: AtomicU32 = AtomicU32::new(NO_CHARGE);

/// The last reading (see [`refresh`]).
pub fn current() -> PowerState {
    unpack(CURRENT.load(Ordering::Relaxed))
}

/// Reads the system once and remembers it. A failed read leaves the last value.
pub fn refresh() {
    let mut s = SYSTEM_POWER_STATUS::default();
    // SAFETY: `s` is a valid out pointer for the duration of the call.
    if unsafe { GetSystemPowerStatus(&raw mut s) }.is_ok() {
        let p = map_status(s.ACLineStatus, s.BatteryFlag, s.BatteryLifePercent);
        CURRENT.store(pack(p), Ordering::Relaxed);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_desktop_has_no_battery_value() {
        assert_eq!(map_status(1, 128, 255), PowerState::NONE);
        assert_eq!(map_status(255, 255, 255), PowerState::NONE);
    }

    #[test]
    fn a_laptop_reports_plugged_and_unplugged() {
        let plugged = map_status(1, 9, 80);
        assert!(plugged.has_battery && !plugged.on_battery);
        assert_eq!(plugged.charge, Some(80));
        let unplugged = map_status(0, 1, 42);
        assert!(unplugged.on_battery);
        assert_eq!(unplugged.charge, Some(42));
        assert_eq!(map_status(0, 1, 255).charge, None);
    }

    #[test]
    fn the_saver_limits_only_on_battery() {
        let on = map_status(0, 1, 50);
        let off = map_status(1, 9, 50);
        assert_eq!(
            saver(on, true, 20),
            Saver {
                capped: true,
                stopped: false,
                charge: Some(50)
            }
        );
        assert!(!saver(on, false, 20).capped);
        assert_eq!(saver(off, true, 20), Saver::OFF);
        assert_eq!(saver(PowerState::NONE, true, 20), Saver::OFF);
    }

    #[test]
    fn low_charge_stops_wallpapers_and_zero_means_never() {
        let low = map_status(0, 5, 19);
        assert!(saver(low, true, 20).stopped);
        assert!(saver(low, false, 20).stopped && !saver(low, false, 20).capped);
        assert!(!saver(low, true, 0).stopped);
        assert!(
            !saver(map_status(0, 1, 20), false, 20).stopped,
            "20 is not below 20"
        );
        assert!(
            !saver(map_status(0, 5, 255), true, 20).stopped,
            "unknown charge"
        );
        assert!(!saver(map_status(1, 9, 5), true, 20).stopped, "plugged in");
    }

    #[test]
    fn packing_round_trips() {
        for p in [
            PowerState::NONE,
            map_status(0, 1, 0),
            map_status(1, 9, 100),
            map_status(0, 5, 255),
        ] {
            assert_eq!(unpack(pack(p)), p);
        }
    }
}

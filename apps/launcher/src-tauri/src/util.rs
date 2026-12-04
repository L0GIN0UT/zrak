//! Small helpers shared by the modules.

use std::sync::{Mutex, MutexGuard, PoisonError};

/// Command result: the error side is a plain string the page can show.
pub type CmdResult<T> = Result<T, String>;

/// Locks a mutex and keeps going if another thread panicked while holding it: every guarded value
/// here is plain data that stays valid, and a poisoned lock must not take the whole app down.
pub fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Milliseconds since the Unix epoch (0 if the clock is before it).
pub fn epoch_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

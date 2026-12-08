//! How long the start took, step by step: a handful of named marks with the time since the process
//! began. They go into the state report, so a slow start after sign-in can be told apart (Windows
//! starting the program late, the desktop not ready, the page loading) without guessing. Nothing
//! but step names and milliseconds is kept, and only in memory.

use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use crate::util::lock;

static BEGAN: OnceLock<Instant> = OnceLock::new();
static MARKS: Mutex<Vec<(String, u64)>> = Mutex::new(Vec::new());
/// Marks later than this are not about the start any more.
const WINDOW: Duration = Duration::from_secs(180);
const MAX_MARKS: usize = 48;

/// The process began (call first thing).
pub fn begin() {
    let _ = BEGAN.set(Instant::now());
}

/// Notes that step `name` was reached now.
pub fn mark(name: impl Into<String>) {
    let Some(began) = BEGAN.get() else { return };
    let at = began.elapsed();
    if at > WINDOW {
        return;
    }
    let mut marks = lock(&MARKS);
    if marks.len() < MAX_MARKS {
        marks.push((
            name.into(),
            u64::try_from(at.as_millis()).unwrap_or(u64::MAX),
        ));
    }
}

/// The marks so far: `(step, milliseconds since the process began)`.
pub fn marks() -> Vec<(String, u64)> {
    lock(&MARKS).clone()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn marks_are_kept_in_order_with_growing_times() {
        begin();
        mark("one");
        mark("two");
        let all = marks();
        let one = all.iter().position(|(n, _)| n == "one");
        let two = all.iter().position(|(n, _)| n == "two");
        assert!(one.is_some() && two.is_some() && one < two);
        assert!(all.windows(2).all(|w| w[0].1 <= w[1].1));
    }
}

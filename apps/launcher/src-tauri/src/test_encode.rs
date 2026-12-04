//! Spike-only: a synthetic test encode (`testsrc2` into the null muxer), enough to exercise start,
//! progress, cancel and exit handling without touching any user file. Not part of release builds.

use serde::Deserialize;

use crate::util::CmdResult;

/// Parameters of the synthetic encode.
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TestEncodeSpec {
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub seconds: u32,
    /// Pace the input at real time (`-re`) so that a long job stays running long enough to cancel.
    #[serde(default)]
    pub realtime: bool,
}

impl TestEncodeSpec {
    pub fn validate(&self) -> CmdResult<()> {
        let ok = (16..=7680).contains(&self.width)
            && (16..=4320).contains(&self.height)
            && (1..=240).contains(&self.fps)
            && (1..=3600).contains(&self.seconds);
        if ok {
            Ok(())
        } else {
            Err("test encode out of range (16..=7680 x 16..=4320, 1..=240 fps, 1..=3600 s)".into())
        }
    }

    /// The argument array (program name excluded).
    pub fn args(&self) -> Vec<String> {
        let mut a: Vec<String> = ["-hide_banner", "-loglevel", "error", "-nostdin"]
            .map(String::from)
            .into();
        a.extend(["-progress".into(), "pipe:1".into(), "-nostats".into()]);
        if self.realtime {
            a.push("-re".into());
        }
        a.extend([
            "-f".into(),
            "lavfi".into(),
            "-i".into(),
            format!(
                "testsrc2=size={}x{}:rate={}",
                self.width, self.height, self.fps
            ),
            "-t".into(),
            self.seconds.to_string(),
            "-f".into(),
            "null".into(),
            "-".into(),
        ]);
        a
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn args_are_an_array_without_shell_text() {
        let spec = TestEncodeSpec {
            width: 1920,
            height: 1080,
            fps: 30,
            seconds: 5,
            realtime: false,
        };
        let args = spec.args();
        assert!(args.contains(&"testsrc2=size=1920x1080:rate=30".to_owned()));
        assert!(!args.contains(&"-re".to_owned()));
        assert_eq!(args.last().map(String::as_str), Some("-"));
        let paced = TestEncodeSpec {
            realtime: true,
            ..spec
        };
        assert!(paced.args().contains(&"-re".to_owned()));
    }

    #[test]
    fn spec_ranges_are_enforced() {
        let ok = TestEncodeSpec {
            width: 640,
            height: 360,
            fps: 30,
            seconds: 1,
            realtime: false,
        };
        assert!(ok.validate().is_ok());
        assert!(TestEncodeSpec { width: 0, ..ok }.validate().is_err());
        assert!(TestEncodeSpec { fps: 1000, ..ok }.validate().is_err());
        assert!(TestEncodeSpec { seconds: 0, ..ok }.validate().is_err());
    }

    #[test]
    fn unknown_spec_fields_are_rejected() {
        let bad = serde_json::from_str::<TestEncodeSpec>(
            r#"{"width":640,"height":360,"fps":30,"seconds":1,"extra":"-i C:/secret"}"#,
        );
        assert!(bad.is_err());
    }
}

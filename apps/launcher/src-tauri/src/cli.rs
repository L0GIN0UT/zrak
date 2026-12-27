//! Command line of the launcher: a handful of flags, parsed strictly (unknown flag = error).

#[cfg(any(feature = "spike", test))]
use std::path::Path;
use std::path::PathBuf;

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Cli {
    /// `--selftest <json>`: run the unattended checks, write the report there, exit 0/1.
    pub selftest: Option<PathBuf>,
    /// `--spawn-and-hang <json>`: start a long ffmpeg, write both PIDs there, keep running.
    pub spawn_and_hang: Option<PathBuf>,
    /// `--export-spike <json>` with `--export-spike-spec <json>`: the export transport spike (spike
    /// builds only): its own small window runs the scenario in the spec and writes the result.
    pub export_spike: Option<PathBuf>,
    pub export_spike_spec: Option<PathBuf>,
    /// `--convert-check <json>` with `--convert-check-spec <json>`: the unattended end-to-end check of
    /// the converter backend (spike builds only; the spec names files in the temp folder).
    pub convert_check: Option<PathBuf>,
    pub convert_check_spec: Option<PathBuf>,
    /// `--wallpaper`: attach to the desktop as soon as the first frame is drawn.
    pub wallpaper: bool,
    /// `--autostart`: started by Windows at sign-in: no launcher window, tray only, and the
    /// wallpapers of the last session come back.
    pub autostart: bool,
    /// `--debug-marker`: draw a solid marker instead of the test scene (placement checks by eye).
    pub debug_marker: bool,
    /// `--duration <seconds>`: quit by itself after this long (wallpaper demos and measurements).
    pub duration_secs: Option<u64>,
    /// `--stats-file <json>`: rewrite this file twice a second with aggregate render numbers.
    pub stats_file: Option<PathBuf>,
    /// `--theme <id>`: which theme to run (the page resolves it; unknown ids fall back there).
    pub theme: Option<String>,
    /// `--no-keys`: never look at the keyboard at all; themes then always see a typing rate of 0.
    /// (Without it only the number of key presses is counted, never which keys; see `keys.rs`.)
    pub no_keys: bool,
    /// `--no-audio`: no peak meter and no loopback capture; themes see level 0 and no spectrum.
    pub no_audio: bool,
    /// `--make-player <out.exe> --make-player-from <setup.zrak>`: write a shared program without a
    /// dialog and exit (spike builds only; both files live in the temp folder).
    pub make_player: Option<PathBuf>,
    pub make_player_from: Option<PathBuf>,
    /// `--player-marker <json>`: a player reports what it is running there (spike builds only).
    pub player_marker: Option<PathBuf>,
    /// `--cursor-sheet <png>`: write a picture of all cursor sets and exit (spike builds only; the
    /// file lives in the temp folder).
    pub cursor_sheet: Option<PathBuf>,
    /// `--no-load`: never read the CPU / GPU load; themes then get no load value.
    pub no_load: bool,
    /// `--quit-running`: ask the running copy of this program to quit the normal way (wallpapers
    /// put back), wait until it has gone and exit; used by the uninstaller.
    pub quit_running: bool,
    /// `--remove-autostart`: remove every start-with-Windows entry of this program and exit; used
    /// by the uninstaller.
    pub remove_autostart: bool,
}

/// Shape check only: lowercase letters, digits and hyphens, 1..=32 characters.
pub(crate) fn valid_theme_id(id: &str) -> bool {
    (1..=32).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn path_arg(flag: &str, it: &mut impl Iterator<Item = String>) -> Result<PathBuf, String> {
    it.next()
        .map(PathBuf::from)
        .ok_or_else(|| format!("{flag} needs a path"))
}

/// Parses the arguments after the program name.
pub fn parse(args: impl IntoIterator<Item = String>) -> Result<Cli, String> {
    let mut cli = Cli::default();
    let mut it = args.into_iter();
    while let Some(arg) = it.next() {
        match arg.as_str() {
            "--selftest" => cli.selftest = Some(path_arg("--selftest", &mut it)?),
            "--spawn-and-hang" => {
                cli.spawn_and_hang = Some(path_arg("--spawn-and-hang", &mut it)?);
            }
            "--export-spike" => cli.export_spike = Some(path_arg("--export-spike", &mut it)?),
            "--export-spike-spec" => {
                cli.export_spike_spec = Some(path_arg("--export-spike-spec", &mut it)?);
            }
            "--convert-check" => cli.convert_check = Some(path_arg("--convert-check", &mut it)?),
            "--convert-check-spec" => {
                cli.convert_check_spec = Some(path_arg("--convert-check-spec", &mut it)?);
            }
            "--stats-file" => cli.stats_file = Some(path_arg("--stats-file", &mut it)?),
            "--make-player" => cli.make_player = Some(path_arg("--make-player", &mut it)?),
            "--make-player-from" => {
                cli.make_player_from = Some(path_arg("--make-player-from", &mut it)?);
            }
            "--player-marker" => cli.player_marker = Some(path_arg("--player-marker", &mut it)?),
            "--cursor-sheet" => cli.cursor_sheet = Some(path_arg("--cursor-sheet", &mut it)?),
            "--wallpaper" => cli.wallpaper = true,
            "--autostart" => cli.autostart = true,
            "--debug-marker" => cli.debug_marker = true,
            "--no-keys" => cli.no_keys = true,
            "--no-audio" => cli.no_audio = true,
            "--no-load" => cli.no_load = true,
            "--quit-running" => cli.quit_running = true,
            "--remove-autostart" => cli.remove_autostart = true,
            "--theme" => {
                let id = it.next().ok_or("--theme needs a theme id")?;
                if !valid_theme_id(&id) {
                    return Err("--theme: use 1-32 lowercase letters, digits or hyphens".into());
                }
                cli.theme = Some(id);
            }
            "--duration" => {
                let raw = it.next().ok_or("--duration needs seconds")?;
                let secs: u64 = raw
                    .parse()
                    .map_err(|_| format!("--duration: '{raw}' is not a whole number"))?;
                if !(1..=86_400).contains(&secs) {
                    return Err("--duration must be 1..=86400 seconds".into());
                }
                cli.duration_secs = Some(secs);
            }
            other => return Err(format!("unknown argument '{other}'")),
        }
    }
    Ok(cli)
}

/// Output files written by diagnostics must live in the system temp directory (never inside the
/// project or the user's folders) and must be `.json`. Returns the canonical target path.
#[cfg(any(feature = "spike", test))]
pub fn validate_output_path(path: &Path) -> Result<PathBuf, String> {
    if !path.is_absolute() {
        return Err(format!("'{}' is not an absolute path", path.display()));
    }
    if path.extension().and_then(|e| e.to_str()) != Some("json") {
        return Err("output path must end in .json".into());
    }
    let file_name = path.file_name().ok_or("output path has no file name")?;
    let parent = path.parent().ok_or("output path has no parent")?;
    let parent = parent
        .canonicalize()
        .map_err(|e| format!("output folder '{}': {e}", parent.display()))?;
    let temp = std::env::temp_dir()
        .canonicalize()
        .map_err(|e| format!("temp folder: {e}"))?;
    if !parent.starts_with(&temp) {
        return Err(format!(
            "output path must be inside the temp folder '{}'",
            temp.display()
        ));
    }
    Ok(parent.join(file_name))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| (*s).to_owned()).collect()
    }

    #[test]
    fn parses_flags() {
        let cli = parse(args(&[
            "--wallpaper",
            "--duration",
            "20",
            "--stats-file",
            "a.json",
        ]));
        let cli = cli.unwrap_or_default();
        assert!(cli.wallpaper);
        assert_eq!(cli.duration_secs, Some(20));
        assert_eq!(cli.stats_file, Some(PathBuf::from("a.json")));
    }

    #[test]
    fn quit_running_is_a_plain_flag() {
        let cli = parse(args(&["--quit-running"])).unwrap_or_default();
        assert!(cli.quit_running && !cli.wallpaper);
    }

    #[test]
    fn rejects_unknown_and_incomplete() {
        assert!(parse(args(&["--bogus"])).is_err());
        assert!(parse(args(&["--selftest"])).is_err());
        assert!(parse(args(&["--duration", "0"])).is_err());
        assert!(parse(args(&["--duration", "x"])).is_err());
    }

    #[test]
    fn no_load_flag_is_off_by_default() {
        assert!(!parse(args(&[])).unwrap_or_default().no_load);
        assert!(parse(args(&["--no-load"])).unwrap_or_default().no_load);
    }

    #[test]
    fn no_keys_flag_is_off_by_default() {
        assert!(!parse(args(&[])).unwrap_or_default().no_keys);
        assert!(parse(args(&["--no-keys"])).unwrap_or_default().no_keys);
        assert!(parse(args(&["--no-keys", "--wallpaper"])).is_ok());
    }

    #[test]
    fn no_audio_flag_is_off_by_default() {
        assert!(!parse(args(&[])).unwrap_or_default().no_audio);
        assert!(parse(args(&["--no-audio"])).unwrap_or_default().no_audio);
        assert!(parse(args(&["--no-audio", "--no-keys"])).is_ok());
    }

    #[test]
    fn theme_flag_checks_shape() {
        let ok = parse(args(&["--theme", "eye-photo"])).unwrap_or_default();
        assert_eq!(ok.theme.as_deref(), Some("eye-photo"));
        assert_eq!(parse(args(&[])).unwrap_or_default().theme, None);
        assert!(parse(args(&["--theme"])).is_err());
        assert!(parse(args(&["--theme", ""])).is_err());
        assert!(parse(args(&["--theme", "Eye"])).is_err());
        assert!(parse(args(&["--theme", "a_b"])).is_err());
        assert!(parse(args(&["--theme", "../x"])).is_err());
        assert!(parse(args(&["--theme", &"a".repeat(33)])).is_err());
        assert!(parse(args(&["--theme", &"a".repeat(32)])).is_ok());
    }

    #[test]
    fn output_path_must_be_json_in_temp() {
        let temp = std::env::temp_dir();
        assert!(validate_output_path(&temp.join("ok.json")).is_ok());
        assert!(validate_output_path(&temp.join("bad.txt")).is_err());
        assert!(validate_output_path(Path::new("relative.json")).is_err());
        let outside = std::env::current_dir().unwrap_or_default().join("x.json");
        if !outside.starts_with(&temp) {
            assert!(validate_output_path(&outside).is_err());
        }
        assert!(validate_output_path(&temp.join("..").join("x.json")).is_err());
    }
}

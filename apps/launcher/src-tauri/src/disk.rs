//! Free space of a drive and the default folders of the converter's save dialog.
//!
//! The page never learns a path: it asks "how much room is there" for an output it picked (a
//! token) or, before it picked one, for the folder the save dialog will open in.

use std::path::{Path, PathBuf};
use windows::core::PCWSTR;
use windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
use windows::Win32::System::Com::CoTaskMemFree;
use windows::Win32::UI::Shell::{
    FOLDERID_Pictures, FOLDERID_Videos, SHGetKnownFolderPath, KF_FLAG_DEFAULT,
};

use crate::export::ExportFormat;

fn wide(path: &Path) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    path.as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

/// Bytes the current user can still write on the drive that holds `dir` (quota aware).
pub fn free_bytes(dir: &Path) -> Option<u64> {
    let w = wide(dir);
    let mut free: u64 = 0;
    // SAFETY: `w` is a NUL-terminated wide string that outlives the call; `free` is a valid
    // out-pointer and the two optional out-parameters are not requested.
    unsafe { GetDiskFreeSpaceExW(PCWSTR(w.as_ptr()), Some(&mut free), None, None) }
        .ok()
        .map(|()| free)
}

/// The user's Videos folder (clips) or Pictures folder (single pictures), when it exists.
pub fn default_folder(format: ExportFormat) -> Option<PathBuf> {
    let id = if format.is_still() {
        &FOLDERID_Pictures
    } else {
        &FOLDERID_Videos
    };
    // SAFETY: `id` is a valid GUID reference; the returned string is freed with `CoTaskMemFree`
    // right after it is copied.
    let path = unsafe {
        let raw = SHGetKnownFolderPath(id, KF_FLAG_DEFAULT, None).ok()?;
        let text = raw.to_string().ok();
        CoTaskMemFree(Some(raw.0 as *const std::ffi::c_void));
        text?
    };
    let p = PathBuf::from(path);
    p.is_dir().then_some(p)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_temp_drive_reports_free_space() {
        assert!(free_bytes(&std::env::temp_dir()).is_some_and(|n| n > 0));
        assert!(free_bytes(Path::new(r"Z:\no\such\drive\folder")).is_none());
    }
}

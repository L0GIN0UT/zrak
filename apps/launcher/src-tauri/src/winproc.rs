//! Process plumbing for child processes: a Job Object that kills them with the app, and a
//! liveness check by PID.

use std::os::windows::io::AsRawHandle;
use std::process::Child;
#[cfg(feature = "spike")]
use windows::Win32::Foundation::WAIT_TIMEOUT;
use windows::Win32::Foundation::{CloseHandle, HANDLE};
use windows::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
#[cfg(feature = "spike")]
use windows::Win32::System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE};

use crate::util::CmdResult;

/// A Job Object with `KILL_ON_JOB_CLOSE`. Every child assigned to it is terminated by the OS when
/// the last handle to the job closes, which happens when this process exits for any reason,
/// including a crash or `Stop-Process`.
pub struct KillOnCloseJob(HANDLE);

// SAFETY: a job handle is a plain kernel handle; it may be used from any thread.
unsafe impl Send for KillOnCloseJob {}
// SAFETY: as above; the Win32 calls made through `&self` are thread-safe.
unsafe impl Sync for KillOnCloseJob {}

impl KillOnCloseJob {
    pub fn new() -> CmdResult<Self> {
        // SAFETY: no security attributes and no name: an anonymous job owned by this process.
        let job = unsafe { CreateJobObjectW(None, windows::core::PCWSTR::null()) }
            .map_err(|e| format!("CreateJobObjectW: {e}"))?;
        let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        // SAFETY: `info` is a valid JOBOBJECT_EXTENDED_LIMIT_INFORMATION and the size matches.
        let set = unsafe {
            SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                (&raw const info).cast(),
                u32::try_from(size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>()).unwrap_or(0),
            )
        };
        if let Err(e) = set {
            // SAFETY: `job` was created above and is not used afterwards.
            let _ = unsafe { CloseHandle(job) };
            return Err(format!("SetInformationJobObject: {e}"));
        }
        Ok(Self(job))
    }

    /// Puts a freshly spawned child into the job. The caller must kill the child if this fails.
    pub fn assign(&self, child: &Child) -> CmdResult<()> {
        let process = HANDLE(child.as_raw_handle());
        // SAFETY: both handles are valid: the job is owned by `self`, the process handle by `child`.
        unsafe { AssignProcessToJobObject(self.0, process) }
            .map_err(|e| format!("AssignProcessToJobObject: {e}"))
    }
}

impl Drop for KillOnCloseJob {
    fn drop(&mut self) {
        // SAFETY: the handle is owned by this value and closed exactly once; closing it kills the
        // remaining children, which is the point.
        let _ = unsafe { CloseHandle(self.0) };
    }
}

/// True while a process with this PID exists and has not exited (selftest and measurements).
#[cfg(feature = "spike")]
pub fn pid_alive(pid: u32) -> bool {
    // SAFETY: plain call; failure (no such process or no access) is treated as "gone".
    let Ok(handle) = (unsafe { OpenProcess(PROCESS_SYNCHRONIZE, false, pid) }) else {
        return false;
    };
    // SAFETY: `handle` is a valid process handle opened above.
    let alive = unsafe { WaitForSingleObject(handle, 0) } == WAIT_TIMEOUT;
    // SAFETY: `handle` is closed exactly once.
    let _ = unsafe { CloseHandle(handle) };
    alive
}

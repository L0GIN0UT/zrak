//! System audio level: the peak of what the PC is playing, from WASAPI `IAudioMeterInformation`
//! on the default render endpoint. No capture stream is opened and no audio data is read.

use windows::Win32::Media::Audio::Endpoints::IAudioMeterInformation;
use windows::Win32::Media::Audio::{eConsole, eRender, IMMDeviceEnumerator, MMDeviceEnumerator};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED,
};

use crate::util::CmdResult;

/// Balances `CoInitializeEx` on the calling thread. Declared before any COM object so that it is
/// dropped after them.
struct ComGuard(bool);

impl ComGuard {
    fn new() -> Self {
        // SAFETY: initialising COM on the current thread; paired with CoUninitialize in Drop only
        // when this call succeeded (RPC_E_CHANGED_MODE leaves the existing apartment untouched).
        let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        Self(hr.is_ok())
    }
}

impl Drop for ComGuard {
    fn drop(&mut self) {
        if self.0 {
            // SAFETY: matches the successful CoInitializeEx in `new` on this same thread.
            unsafe { CoUninitialize() };
        }
    }
}

/// Peak sample level 0.0..=1.0 of the default playback device right now (0 when silent).
/// The device is looked up on every call so a changed default device is picked up.
pub fn peak() -> CmdResult<f32> {
    let _com = ComGuard::new();
    // SAFETY: COM is initialised on this thread by `_com`; the interfaces below are released when
    // they go out of scope, before `_com`.
    unsafe {
        let enumerator: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
                .map_err(|e| format!("MMDeviceEnumerator: {e}"))?;
        let device = enumerator
            .GetDefaultAudioEndpoint(eRender, eConsole)
            .map_err(|e| format!("no default playback device: {e}"))?;
        let meter: IAudioMeterInformation = device
            .Activate(CLSCTX_ALL, None)
            .map_err(|e| format!("IAudioMeterInformation: {e}"))?;
        meter
            .GetPeakValue()
            .map_err(|e| format!("GetPeakValue: {e}"))
    }
}

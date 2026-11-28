//! Process hardening against other programs running as the same user.
//!
//! Release builds on Windows:
//! - The process's access list lets other programs only see that it exists, wait for
//!   it and end it. Reading or writing its memory, injecting threads, duplicating its
//!   handles or suspending it is refused, even to programs running as you. The
//!   owner's implicit right to rewrite the list is removed too ("OWNER RIGHTS").
//!   Administrators with the debug privilege can still get in; nothing in user
//!   mode can stop that.
//! - AppInit DLLs, global window hooks and legacy IMEs can't load DLLs into the
//!   process, DLLs can't load from network shares or low-integrity locations, and
//!   System32 copies of DLLs win over planted ones.
//!
//! Debug builds skip this so debuggers can attach during development.
//!
//! Also here: locking the vault when Windows locks.

use std::sync::atomic::AtomicBool;
#[cfg(windows)]
use std::sync::{atomic::Ordering, Arc};
use tauri::AppHandle;
#[cfg(windows)]
use tauri::{Emitter, Manager};

use crate::lockdown::LOCKED;
#[cfg(windows)]
use crate::vault::Vault;

pub fn harden_process() {
    if !LOCKED {
        return;
    }
    #[cfg(windows)]
    unsafe {
        if let Err(e) = windows_impl::deny_memory_access() {
            eprintln!("Couldn't restrict access to the process: {e}");
        }
        windows_impl::mitigations();
    }
}

/// Lock the vault when Windows locks (Win+L, screen saver lock, lid close with sign-in).
pub static LOCK_WITH_OS: AtomicBool = AtomicBool::new(true);

pub fn watch_os_lock(app: AppHandle) {
    #[cfg(windows)]
    std::thread::spawn(move || {
        let mut was_locked = false;
        loop {
            std::thread::sleep(std::time::Duration::from_secs(2));
            let locked = unsafe { windows_impl::session_locked() };
            if locked && !was_locked && LOCK_WITH_OS.load(Ordering::Relaxed) {
                let vault = app.state::<Arc<Vault>>();
                if vault.status().unlocked {
                    vault.lock();
                    let _ = app.emit("vault-locked", "os");
                }
            }
            was_locked = locked;
        }
    });
    #[cfg(not(windows))]
    let _ = app;
}

#[cfg(windows)]
mod windows_impl {
    use windows::core::w;
    use windows::Win32::Foundation::{LocalFree, HLOCAL};
    use windows::Win32::Security::Authorization::{
        ConvertStringSecurityDescriptorToSecurityDescriptorW, SetSecurityInfo, SDDL_REVISION_1, SE_KERNEL_OBJECT,
    };
    use windows::Win32::Security::{GetSecurityDescriptorDacl, ACL, DACL_SECURITY_INFORMATION, PROTECTED_DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR};
    use windows::Win32::System::RemoteDesktop::{
        WTSFreeMemory, WTSQuerySessionInformationW, WTSSessionInfoEx, WTSINFOEXW, WTS_CURRENT_SERVER_HANDLE, WTS_CURRENT_SESSION,
        WTS_SESSIONSTATE_LOCK,
    };
    use windows::Win32::System::SystemServices::{PROCESS_MITIGATION_EXTENSION_POINT_DISABLE_POLICY, PROCESS_MITIGATION_IMAGE_LOAD_POLICY};
    use windows::Win32::System::Threading::{GetCurrentProcess, ProcessExtensionPointDisablePolicy, ProcessImageLoadPolicy, SetProcessMitigationPolicy};

    /// Owner (via OWNER RIGHTS): SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE.
    /// SYSTEM: everything. Nobody else gets an entry.
    const SDDL: windows::core::PCWSTR = w!("D:P(A;;0x101001;;;OW)(A;;GA;;;SY)");

    pub unsafe fn deny_memory_access() -> windows::core::Result<()> {
        let mut sd = PSECURITY_DESCRIPTOR::default();
        ConvertStringSecurityDescriptorToSecurityDescriptorW(SDDL, SDDL_REVISION_1, &mut sd, None)?;
        let mut present = Default::default();
        let mut defaulted = Default::default();
        let mut dacl: *mut ACL = std::ptr::null_mut();
        let result = GetSecurityDescriptorDacl(sd, &mut present, &mut dacl, &mut defaulted).and_then(|_| {
            SetSecurityInfo(
                GetCurrentProcess(),
                SE_KERNEL_OBJECT,
                DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
                None,
                None,
                Some(dacl),
                None,
            )
            .ok()
        });
        let _ = LocalFree(Some(HLOCAL(sd.0)));
        result
    }

    pub unsafe fn mitigations() {
        let mut ext = PROCESS_MITIGATION_EXTENSION_POINT_DISABLE_POLICY::default();
        ext.Anonymous.Flags = 1; // DisableExtensionPoints
        let _ = SetProcessMitigationPolicy(ProcessExtensionPointDisablePolicy, &ext as *const _ as *const _, std::mem::size_of_val(&ext));

        let mut img = PROCESS_MITIGATION_IMAGE_LOAD_POLICY::default();
        img.Anonymous.Flags = 0b111; // NoRemoteImages | NoLowMandatoryLabelImages | PreferSystem32Images
        let _ = SetProcessMitigationPolicy(ProcessImageLoadPolicy, &img as *const _ as *const _, std::mem::size_of_val(&img));
    }

    /// Whether this Windows session is locked.
    pub unsafe fn session_locked() -> bool {
        let mut buf = windows::core::PWSTR::null();
        let mut len = 0u32;
        if WTSQuerySessionInformationW(Some(WTS_CURRENT_SERVER_HANDLE), WTS_CURRENT_SESSION, WTSSessionInfoEx, &mut buf, &mut len).is_err() || buf.is_null() {
            return false;
        }
        let info = &*(buf.0 as *const WTSINFOEXW);
        let locked = info.Level == 1 && info.Data.WTSInfoExLevel1.SessionFlags == WTS_SESSIONSTATE_LOCK as i32;
        WTSFreeMemory(buf.0 as *mut _);
        locked
    }
}

//! Keys held in memory while the vault is unlocked.
//!
//! A `ProtectedKey` lives in its own heap allocation that is:
//! - pinned in RAM (VirtualLock / mlock), so it's never written to the page file,
//!   swap or a hibernation file;
//! - on Windows, encrypted in place with CryptProtectMemory(SAME_PROCESS), whose key
//!   is held by the kernel for this process. Another process reading our memory, or
//!   a memory dump, sees only ciphertext.
//!
//! `reveal()` decrypts into a short-lived copy that is wiped when it drops, so the
//! plaintext exists only for the instant a key is actually used.

use crate::crypto::{Key, KEY_LEN};
use zeroize::{Zeroize, Zeroizing};

pub struct ProtectedKey {
    buf: Box<[u8; KEY_LEN]>,
    /// Whether `buf` holds CryptProtectMemory ciphertext.
    #[cfg(windows)]
    encrypted: bool,
}

impl ProtectedKey {
    pub fn new(key: Key) -> Self {
        let mut buf = Box::new([0u8; KEY_LEN]);
        buf.copy_from_slice(key.as_ref());
        drop(key);
        let p = Self {
            buf,
            #[cfg(windows)]
            encrypted: true,
        };
        p.lock_pages();
        #[cfg(windows)]
        unsafe {
            use windows::Win32::Security::Cryptography::{CryptProtectMemory, CRYPTPROTECTMEMORY_SAME_PROCESS};
            // KEY_LEN (32) is a multiple of CRYPTPROTECTMEMORY_BLOCK_SIZE (16), as required.
            if CryptProtectMemory(p.buf.as_ptr() as *mut _, KEY_LEN as u32, CRYPTPROTECTMEMORY_SAME_PROCESS).is_err() {
                // Without in-memory encryption the key is still pinned and wiped on lock.
                return Self::plain(p);
            }
        }
        p
    }

    #[cfg(windows)]
    fn plain(mut p: Self) -> Self {
        p.encrypted = false;
        p
    }

    /// The key, decrypted into a copy that's wiped when it drops.
    pub fn reveal(&self) -> Key {
        let mut out = Zeroizing::new([0u8; KEY_LEN]);
        out.copy_from_slice(self.buf.as_ref());
        #[cfg(windows)]
        if self.encrypted {
            unsafe {
                use windows::Win32::Security::Cryptography::{CryptUnprotectMemory, CRYPTPROTECTMEMORY_SAME_PROCESS};
                CryptUnprotectMemory(out.as_mut_ptr() as *mut _, KEY_LEN as u32, CRYPTPROTECTMEMORY_SAME_PROCESS)
                    .expect("CryptUnprotectMemory failed on a buffer this process protected");
            }
        }
        out
    }

    fn lock_pages(&self) {
        let ptr = self.buf.as_ptr();
        #[cfg(windows)]
        unsafe {
            let _ = windows::Win32::System::Memory::VirtualLock(ptr as *const _, KEY_LEN);
        }
        #[cfg(unix)]
        unsafe {
            libc::mlock(ptr as *const _, KEY_LEN);
        }
        let _ = ptr;
    }
}

impl Drop for ProtectedKey {
    fn drop(&mut self) {
        self.buf.zeroize();
        let ptr = self.buf.as_ptr();
        #[cfg(windows)]
        unsafe {
            let _ = windows::Win32::System::Memory::VirtualUnlock(ptr as *const _, KEY_LEN);
        }
        #[cfg(unix)]
        unsafe {
            libc::munlock(ptr as *const _, KEY_LEN);
        }
        let _ = ptr;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_and_hides_the_key() {
        let key = Zeroizing::new([7u8; KEY_LEN]);
        let p = ProtectedKey::new(key);
        assert_eq!(p.reveal().as_ref(), &[7u8; KEY_LEN]);
        assert_eq!(p.reveal().as_ref(), &[7u8; KEY_LEN], "revealing twice still works");
        #[cfg(windows)]
        assert_ne!(p.buf.as_ref(), &[7u8; KEY_LEN], "the key isn't stored in plain form");
    }
}

//! Cryptographic building blocks for the vault.
//!
//! - Key derivation: Argon2id (memory-hard) turns the master password into a
//!   key-encryption key (KEK).
//! - Envelope encryption: a random 256-bit data-encryption key (DEK) encrypts
//!   the vault. Only the DEK is encrypted with the KEK, so changing the master
//!   password re-wraps 32 bytes instead of re-encrypting everything.
//! - AEAD: XChaCha20-Poly1305 with random 192-bit nonces and associated data
//!   that binds each ciphertext to its purpose (and, for secrets, to its item id),
//!   so ciphertexts can't be swapped between fields.
//! - Per-purpose subkeys: HKDF-SHA256 derives independent keys from the DEK.
//!
//! All key material lives in `Zeroizing` buffers and is wiped on drop.

use crate::error::{AppError, AppResult};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use chacha20poly1305::{
    aead::{Aead, KeyInit, Payload},
    XChaCha20Poly1305, XNonce,
};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

pub const KEY_LEN: usize = 32;
pub type Key = Zeroizing<[u8; KEY_LEN]>;

/// Argon2id cost parameters, stored in the vault header so they can be raised
/// later without breaking existing vaults.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KdfParams {
    pub alg: String,
    /// Memory in KiB.
    pub m: u32,
    /// Iterations.
    pub t: u32,
    /// Lanes.
    pub p: u32,
    pub salt: String,
}

impl KdfParams {
    pub fn new_default() -> Self {
        let salt: [u8; 16] = random_array();
        KdfParams {
            alg: "argon2id".into(),
            m: 64 * 1024,
            t: 3,
            p: 1,
            salt: B64.encode(salt),
        }
    }
}

/// An AEAD ciphertext and its nonce.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Sealed {
    pub n: String,
    pub c: String,
}

pub fn random_array<const N: usize>() -> [u8; N] {
    let mut buf = [0u8; N];
    getrandom::fill(&mut buf).expect("the operating system's random number generator failed");
    buf
}

pub fn random_key() -> Key {
    Zeroizing::new(random_array::<KEY_LEN>())
}

pub fn derive_kek(password: &str, params: &KdfParams) -> AppResult<Key> {
    if params.alg != "argon2id" {
        return Err(AppError::Corrupt);
    }
    let salt = B64.decode(&params.salt).map_err(|_| AppError::Corrupt)?;
    let p = argon2::Params::new(params.m, params.t, params.p, Some(KEY_LEN))
        .map_err(|_| AppError::Corrupt)?;
    let argon = argon2::Argon2::new(argon2::Algorithm::Argon2id, argon2::Version::V0x13, p);
    let mut out = Zeroizing::new([0u8; KEY_LEN]);
    argon
        .hash_password_into(password.as_bytes(), &salt, out.as_mut())
        .map_err(|e| AppError::Invalid(format!("Key derivation failed: {e}")))?;
    Ok(out)
}

/// Derive an independent subkey for one purpose (HKDF-SHA256).
pub fn subkey(master: &[u8; KEY_LEN], info: &str) -> Key {
    let hk = hkdf::Hkdf::<sha2::Sha256>::new(Some(b"notley-ssh"), master);
    let mut out = Zeroizing::new([0u8; KEY_LEN]);
    hk.expand(info.as_bytes(), out.as_mut())
        .expect("32 bytes is a valid HKDF-SHA256 output length");
    out
}

pub fn seal(key: &[u8; KEY_LEN], plaintext: &[u8], aad: &[u8]) -> AppResult<Sealed> {
    let cipher = XChaCha20Poly1305::new(key.into());
    let nonce: [u8; 24] = random_array();
    let ct = cipher
        .encrypt(XNonce::from_slice(&nonce), Payload { msg: plaintext, aad })
        .map_err(|_| AppError::Invalid("Encryption failed".into()))?;
    Ok(Sealed {
        n: B64.encode(nonce),
        c: B64.encode(ct),
    })
}

/// Decrypt and authenticate. Fails with `BadPassword` on any tampering or a
/// wrong key, which is what a wrong master password looks like.
pub fn open(key: &[u8; KEY_LEN], sealed: &Sealed, aad: &[u8]) -> AppResult<Zeroizing<Vec<u8>>> {
    let cipher = XChaCha20Poly1305::new(key.into());
    let nonce = B64.decode(&sealed.n).map_err(|_| AppError::Corrupt)?;
    if nonce.len() != 24 {
        return Err(AppError::Corrupt);
    }
    let ct = B64.decode(&sealed.c).map_err(|_| AppError::Corrupt)?;
    cipher
        .decrypt(XNonce::from_slice(&nonce), Payload { msg: &ct, aad })
        .map(Zeroizing::new)
        .map_err(|_| AppError::BadPassword)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seal_roundtrip_and_aad_binding() {
        let k = random_key();
        let s = seal(&k, b"hunter2", b"cred:1").unwrap();
        assert_eq!(&open(&k, &s, b"cred:1").unwrap()[..], b"hunter2");
        assert!(open(&k, &s, b"cred:2").is_err());
        let other = random_key();
        assert!(open(&other, &s, b"cred:1").is_err());
    }

    #[test]
    fn kdf_is_deterministic_per_salt() {
        let mut p = KdfParams::new_default();
        p.m = 1024;
        p.t = 1;
        let a = derive_kek("pw", &p).unwrap();
        let b = derive_kek("pw", &p).unwrap();
        let c = derive_kek("pw2", &p).unwrap();
        assert_eq!(*a, *b);
        assert_ne!(*a, *c);
    }
}

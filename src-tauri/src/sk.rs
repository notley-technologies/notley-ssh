//! FIDO2 security-key SSH keys (YubiKey and similar), compatible with OpenSSH's
//! `ssh-keygen -t ecdsa-sk` / `-t ed25519-sk`.
//!
//! The private key never leaves the security key. What we store (as a standard
//! OpenSSH "sk" private key file, so it can be exported and used with `ssh` too) is
//! the public key, the application ("ssh:"), flags, and a *key handle* that tells the
//! security key which of its keys to use. Signing needs the security key plugged in
//! and a touch (and its PIN, for keys created with "require PIN").
//!
//! On Windows, apps that aren't running as administrator can't talk to FIDO devices
//! directly; everything goes through webauthn.dll (the same route Win32-OpenSSH
//! uses). The authenticator signs `authenticatorData || SHA-256(clientData)`; passing
//! the SSH message as the client data makes that exactly what an OpenSSH server
//! verifies: `SHA-256(application) || flags || counter || SHA-256(message)`.

// Talking to the device is Windows-only for now, so elsewhere these helpers go unused.
#![cfg_attr(not(windows), allow(dead_code))]

use crate::error::{AppError, AppResult};
use russh::keys::ssh_key::private::{KeypairData, SkEcdsaSha2NistP256 as SkEcdsaPriv, SkEd25519 as SkEd25519Priv};
use russh::keys::ssh_key::public::{EcdsaPublicKey, Ed25519PublicKey, SkEcdsaSha2NistP256, SkEd25519};
use russh::keys::ssh_key::{HashAlg, PrivateKey};
use std::future::Future;
use std::sync::atomic::{AtomicIsize, Ordering};

pub const APPLICATION: &str = "ssh:";
/// Flags stored with the key, as OpenSSH defines them.
pub const FLAG_USER_PRESENCE: u8 = 0x01;
pub const FLAG_USER_VERIFICATION: u8 = 0x04;

/// The main window, so security-key prompts are attached to it.
pub static MAIN_WINDOW: AtomicIsize = AtomicIsize::new(0);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SkKind {
    Ecdsa,
    Ed25519,
}

/// What a security key returns for a signature request.
pub struct RawAssertion {
    pub auth_data: Vec<u8>,
    /// DER for ECDSA, 64 raw bytes for Ed25519.
    pub signature: Vec<u8>,
}

/// The security-key parts of a stored key, if it is one.
pub struct SkKey {
    pub kind: SkKind,
    pub key_handle: Vec<u8>,
    pub application: String,
    pub flags: u8,
}

impl SkKey {
    pub fn from_private(key: &PrivateKey) -> Option<Self> {
        match key.key_data() {
            KeypairData::SkEcdsaSha2NistP256(k) => Some(Self {
                kind: SkKind::Ecdsa,
                key_handle: k.key_handle().to_vec(),
                application: k.public().application().to_string(),
                flags: k.flags(),
            }),
            KeypairData::SkEd25519(k) => Some(Self {
                kind: SkKind::Ed25519,
                key_handle: k.key_handle().to_vec(),
                application: k.public().application().to_string(),
                flags: k.flags(),
            }),
            _ => None,
        }
    }
}

// ---------- SSH wire format ----------

fn put_string(out: &mut Vec<u8>, bytes: &[u8]) {
    out.extend_from_slice(&(bytes.len() as u32).to_be_bytes());
    out.extend_from_slice(bytes);
}

/// An SSH mpint from unsigned big-endian bytes.
fn put_mpint(out: &mut Vec<u8>, bytes: &[u8]) {
    let trimmed: &[u8] = {
        let first = bytes.iter().position(|&b| b != 0).unwrap_or(bytes.len());
        &bytes[first..]
    };
    let mut v = Vec::with_capacity(trimmed.len() + 1);
    if trimmed.first().is_some_and(|b| b & 0x80 != 0) {
        v.push(0);
    }
    v.extend_from_slice(trimmed);
    put_string(out, &v);
}

/// (r, s) from a DER ECDSA signature: SEQUENCE { INTEGER r, INTEGER s }.
fn der_ecdsa(der: &[u8]) -> AppResult<(&[u8], &[u8])> {
    let bad = || AppError::Invalid("The security key returned a signature that couldn't be read.".into());
    fn len(d: &[u8], i: &mut usize) -> Option<usize> {
        let b = *d.get(*i)?;
        *i += 1;
        if b < 0x80 {
            return Some(b as usize);
        }
        let n = (b & 0x7f) as usize;
        let mut l = 0usize;
        for _ in 0..n {
            l = (l << 8) | *d.get(*i)? as usize;
            *i += 1;
        }
        Some(l)
    }
    let mut i = 0;
    if der.first() != Some(&0x30) {
        return Err(bad());
    }
    i += 1;
    len(der, &mut i).ok_or_else(bad)?;
    let mut ints = [&der[0..0]; 2];
    for slot in &mut ints {
        if der.get(i) != Some(&0x02) {
            return Err(bad());
        }
        i += 1;
        let l = len(der, &mut i).ok_or_else(bad)?;
        *slot = der.get(i..i + l).ok_or_else(bad)?;
        i += l;
    }
    Ok((ints[0], ints[1]))
}

/// The SSH signature blob for a security-key assertion:
/// string(type) string(signature) byte(flags) uint32(counter).
pub fn signature_blob(kind: SkKind, a: &RawAssertion) -> AppResult<Vec<u8>> {
    if a.auth_data.len() < 37 {
        return Err(AppError::Invalid("The security key returned incomplete data.".into()));
    }
    let flags = a.auth_data[32];
    let counter = &a.auth_data[33..37];
    let mut blob = Vec::new();
    match kind {
        SkKind::Ecdsa => {
            put_string(&mut blob, b"sk-ecdsa-sha2-nistp256@openssh.com");
            let (r, s) = der_ecdsa(&a.signature)?;
            let mut inner = Vec::new();
            put_mpint(&mut inner, r);
            put_mpint(&mut inner, s);
            put_string(&mut blob, &inner);
        }
        SkKind::Ed25519 => {
            put_string(&mut blob, b"sk-ssh-ed25519@openssh.com");
            if a.signature.len() != 64 {
                return Err(AppError::Invalid("The security key returned a signature of the wrong size.".into()));
            }
            put_string(&mut blob, &a.signature);
        }
    }
    blob.push(flags);
    blob.extend_from_slice(counter);
    Ok(blob)
}

// ---------- russh signer ----------

#[derive(Debug, thiserror::Error)]
pub enum SignError {
    #[error(transparent)]
    Send(#[from] russh::SendError),
    #[error("{0}")]
    App(#[from] AppError),
}

/// Signs SSH authentication with a security key. `sign` asks the device (or, in
/// tests, a software stand-in) for an assertion over the message.
pub struct SkSigner<F> {
    pub kind: SkKind,
    pub sign: F,
}

impl<F> russh::Signer for SkSigner<F>
where
    F: Fn(Vec<u8>) -> AppResult<RawAssertion> + Clone + Send + Sync + 'static,
{
    type Error = SignError;

    fn auth_sign(
        &mut self,
        _key: &russh::keys::agent::AgentIdentity,
        _hash_alg: Option<HashAlg>,
        to_sign: Vec<u8>,
    ) -> impl Future<Output = Result<Vec<u8>, Self::Error>> + Send {
        let sign = self.sign.clone();
        let kind = self.kind;
        async move {
            let message = to_sign.clone();
            // The OS prompt blocks until the key is touched (or the user cancels).
            let raw = tokio::task::spawn_blocking(move || sign(message))
                .await
                .map_err(|e| AppError::Invalid(e.to_string()))??;
            let blob = signature_blob(kind, &raw)?;
            let mut out = to_sign;
            put_string(&mut out, &blob);
            Ok(out)
        }
    }
}

/// Ask the security key that holds `key` to sign `message`.
pub fn sign_with_device(key: &SkKey, message: &[u8]) -> AppResult<RawAssertion> {
    imp::assert(MAIN_WINDOW.load(Ordering::Relaxed), key, message)
}

// ---------- creating keys ----------

/// Make a new key on a security key. `require_pin` adds OpenSSH's "verify-required".
pub fn create(kind: SkKind, require_pin: bool, comment: &str) -> AppResult<PrivateKey> {
    let made = imp::make_credential(MAIN_WINDOW.load(Ordering::Relaxed), kind, require_pin)?;
    let flags = FLAG_USER_PRESENCE | if require_pin { FLAG_USER_VERIFICATION } else { 0 };
    let data = match kind {
        SkKind::Ecdsa => {
            let mut sec1 = vec![0x04];
            sec1.extend_from_slice(&made.x);
            sec1.extend_from_slice(made.y.as_deref().ok_or_else(|| AppError::Invalid("The security key returned an incomplete public key.".into()))?);
            let point = match EcdsaPublicKey::from_sec1_bytes(&sec1)? {
                EcdsaPublicKey::NistP256(p) => p,
                _ => return Err(AppError::Invalid("The security key returned a key on the wrong curve.".into())),
            };
            KeypairData::SkEcdsaSha2NistP256(SkEcdsaPriv::new(SkEcdsaSha2NistP256::new(point, APPLICATION), flags, made.credential_id)?)
        }
        SkKind::Ed25519 => {
            let pk: [u8; 32] = made.x.as_slice().try_into().map_err(|_| AppError::Invalid("The security key returned a malformed Ed25519 key.".into()))?;
            KeypairData::SkEd25519(SkEd25519Priv::new(SkEd25519::new(Ed25519PublicKey(pk), APPLICATION), flags, made.credential_id)?)
        }
    };
    Ok(PrivateKey::new(data, comment)?)
}

pub struct MadeCredential {
    pub credential_id: Vec<u8>,
    pub x: Vec<u8>,
    pub y: Option<Vec<u8>>,
}

/// Pull the COSE public key out of authenticator data with attested credential data.
pub fn parse_attested_key(auth_data: &[u8]) -> AppResult<(Vec<u8>, Option<Vec<u8>>)> {
    let bad = || AppError::Invalid("The security key's reply couldn't be read.".into());
    // rpIdHash(32) flags(1) counter(4) aaguid(16) credIdLen(2) credId(...) cosePublicKey(CBOR)
    if auth_data.len() < 55 || auth_data[32] & 0x40 == 0 {
        return Err(bad());
    }
    let id_len = u16::from_be_bytes([auth_data[53], auth_data[54]]) as usize;
    let cose = auth_data.get(55 + id_len..).ok_or_else(bad)?;
    let map = cbor::int_map(cose).ok_or_else(bad)?;
    let x = map.iter().find(|(k, _)| *k == -2).and_then(|(_, v)| v.clone()).ok_or_else(bad)?;
    let y = map.iter().find(|(k, _)| *k == -3).and_then(|(_, v)| v.clone());
    Ok((x, y))
}

/// Just enough CBOR to read a COSE key: a map with integer keys whose values are
/// integers (skipped) or byte strings.
mod cbor {
    fn head(d: &[u8], i: &mut usize) -> Option<(u8, u64)> {
        let b = *d.get(*i)?;
        *i += 1;
        let major = b >> 5;
        let info = b & 0x1f;
        let val = match info {
            0..=23 => info as u64,
            24 => {
                let v = *d.get(*i)? as u64;
                *i += 1;
                v
            }
            25 => {
                let v = u16::from_be_bytes(d.get(*i..*i + 2)?.try_into().ok()?) as u64;
                *i += 2;
                v
            }
            26 => {
                let v = u32::from_be_bytes(d.get(*i..*i + 4)?.try_into().ok()?) as u64;
                *i += 4;
                v
            }
            _ => return None,
        };
        Some((major, val))
    }

    pub fn int_map(d: &[u8]) -> Option<Vec<(i64, Option<Vec<u8>>)>> {
        let mut i = 0;
        let (major, n) = head(d, &mut i)?;
        if major != 5 {
            return None;
        }
        let mut out = Vec::new();
        for _ in 0..n {
            let (km, kv) = head(d, &mut i)?;
            let key = match km {
                0 => kv as i64,
                1 => -1 - kv as i64,
                _ => return None,
            };
            let (vm, vv) = head(d, &mut i)?;
            let value = match vm {
                0 | 1 => None,
                2 => {
                    let v = d.get(i..i + vv as usize)?.to_vec();
                    i += vv as usize;
                    Some(v)
                }
                _ => return None,
            };
            out.push((key, value));
        }
        Some(out)
    }
}

#[cfg(windows)]
mod imp {
    use super::*;
    use windows::core::{HRESULT, PCWSTR};
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Networking::WindowsWebServices::*;

    const TIMEOUT_MS: u32 = 60_000;
    const COSE_ES256: i32 = -7;
    const COSE_EDDSA: i32 = -8;
    const NTE_USER_CANCELLED: i32 = 0x8009_0036u32 as i32;

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(Some(0)).collect()
    }

    fn error(e: windows::core::Error, kind: Option<SkKind>) -> AppError {
        let hr: HRESULT = e.code();
        if hr.0 == NTE_USER_CANCELLED {
            return AppError::Invalid("Cancelled.".into());
        }
        let name = unsafe { WebAuthNGetErrorName(hr).to_string().unwrap_or_default() };
        match name.as_str() {
            "NotAllowedError" => AppError::Invalid("The security key wasn't touched in time, or the request was cancelled.".into()),
            "NotSupportedError" if kind == Some(SkKind::Ed25519) => {
                AppError::Invalid("That security key (or this version of Windows) can't make Ed25519 keys. Choose ECDSA instead.".into())
            }
            "NotSupportedError" => AppError::Invalid("That security key doesn't support what's needed.".into()),
            "InvalidStateError" | "UnknownError" if kind.is_none() => {
                AppError::Invalid("That security key doesn't hold this SSH key. Plug in the one you created it on.".into())
            }
            _ => AppError::Invalid(format!("Windows couldn't use the security key ({name}, {:#010x}).", hr.0)),
        }
    }

    pub fn make_credential(hwnd: isize, kind: SkKind, require_pin: bool) -> AppResult<MadeCredential> {
        let rp_id = wide(APPLICATION);
        let rp = WEBAUTHN_RP_ENTITY_INFORMATION {
            dwVersion: WEBAUTHN_RP_ENTITY_INFORMATION_CURRENT_VERSION,
            pwszId: PCWSTR(rp_id.as_ptr()),
            pwszName: PCWSTR(rp_id.as_ptr()),
            pwszIcon: PCWSTR::null(),
        };
        // OpenSSH uses an all-zero user ID for keys that aren't stored on the device.
        let mut user_id = [0u8; 32];
        let user_name = wide("openssh");
        let user = WEBAUTHN_USER_ENTITY_INFORMATION {
            dwVersion: WEBAUTHN_USER_ENTITY_INFORMATION_CURRENT_VERSION,
            cbId: user_id.len() as u32,
            pbId: user_id.as_mut_ptr(),
            pwszName: PCWSTR(user_name.as_ptr()),
            pwszIcon: PCWSTR::null(),
            pwszDisplayName: PCWSTR(user_name.as_ptr()),
        };
        let mut algs = [WEBAUTHN_COSE_CREDENTIAL_PARAMETER {
            dwVersion: WEBAUTHN_COSE_CREDENTIAL_PARAMETER_CURRENT_VERSION,
            pwszCredentialType: WEBAUTHN_CREDENTIAL_TYPE_PUBLIC_KEY,
            lAlg: if kind == SkKind::Ecdsa { COSE_ES256 } else { COSE_EDDSA },
        }];
        let params = WEBAUTHN_COSE_CREDENTIAL_PARAMETERS { cCredentialParameters: 1, pCredentialParameters: algs.as_mut_ptr() };
        let mut challenge: Vec<u8> = crate::crypto::random_array::<32>().to_vec();
        let client = WEBAUTHN_CLIENT_DATA {
            dwVersion: WEBAUTHN_CLIENT_DATA_CURRENT_VERSION,
            cbClientDataJSON: challenge.len() as u32,
            pbClientDataJSON: challenge.as_mut_ptr(),
            pwszHashAlgId: WEBAUTHN_HASH_ALGORITHM_SHA_256,
        };
        let opts = WEBAUTHN_AUTHENTICATOR_MAKE_CREDENTIAL_OPTIONS {
            dwVersion: WEBAUTHN_AUTHENTICATOR_MAKE_CREDENTIAL_OPTIONS_VERSION_3,
            dwTimeoutMilliseconds: TIMEOUT_MS,
            // Security keys only: Windows Hello and phones can't do SSH signatures.
            dwAuthenticatorAttachment: WEBAUTHN_AUTHENTICATOR_ATTACHMENT_CROSS_PLATFORM_U2F_V2,
            bRequireResidentKey: false.into(),
            dwUserVerificationRequirement: if require_pin {
                WEBAUTHN_USER_VERIFICATION_REQUIREMENT_REQUIRED
            } else {
                WEBAUTHN_USER_VERIFICATION_REQUIREMENT_DISCOURAGED
            },
            dwAttestationConveyancePreference: WEBAUTHN_ATTESTATION_CONVEYANCE_PREFERENCE_NONE,
            ..Default::default()
        };
        unsafe {
            let att = WebAuthNAuthenticatorMakeCredential(HWND(hwnd as *mut _), &rp, &user, &params, &client, Some(&opts))
                .map_err(|e| error(e, Some(kind)))?;
            let a = &*att;
            let credential_id = std::slice::from_raw_parts(a.pbCredentialId, a.cbCredentialId as usize).to_vec();
            let auth_data = std::slice::from_raw_parts(a.pbAuthenticatorData, a.cbAuthenticatorData as usize).to_vec();
            WebAuthNFreeCredentialAttestation(Some(att));
            let (x, y) = parse_attested_key(&auth_data)?;
            Ok(MadeCredential { credential_id, x, y })
        }
    }

    pub fn assert(hwnd: isize, key: &SkKey, message: &[u8]) -> AppResult<RawAssertion> {
        let rp_id = wide(&key.application);
        let mut id = key.key_handle.clone();
        let mut allow = [WEBAUTHN_CREDENTIAL {
            dwVersion: WEBAUTHN_CREDENTIAL_CURRENT_VERSION,
            cbId: id.len() as u32,
            pbId: id.as_mut_ptr(),
            pwszCredentialType: WEBAUTHN_CREDENTIAL_TYPE_PUBLIC_KEY,
        }];
        // The SSH message goes in as the "client data"; Windows hashes it with SHA-256.
        let mut data = message.to_vec();
        let client = WEBAUTHN_CLIENT_DATA {
            dwVersion: WEBAUTHN_CLIENT_DATA_CURRENT_VERSION,
            cbClientDataJSON: data.len() as u32,
            pbClientDataJSON: data.as_mut_ptr(),
            pwszHashAlgId: WEBAUTHN_HASH_ALGORITHM_SHA_256,
        };
        let opts = WEBAUTHN_AUTHENTICATOR_GET_ASSERTION_OPTIONS {
            dwVersion: WEBAUTHN_AUTHENTICATOR_GET_ASSERTION_OPTIONS_VERSION_1,
            dwTimeoutMilliseconds: TIMEOUT_MS,
            CredentialList: WEBAUTHN_CREDENTIALS { cCredentials: 1, pCredentials: allow.as_mut_ptr() },
            dwAuthenticatorAttachment: WEBAUTHN_AUTHENTICATOR_ATTACHMENT_CROSS_PLATFORM_U2F_V2,
            dwUserVerificationRequirement: if key.flags & FLAG_USER_VERIFICATION != 0 {
                WEBAUTHN_USER_VERIFICATION_REQUIREMENT_REQUIRED
            } else {
                WEBAUTHN_USER_VERIFICATION_REQUIREMENT_DISCOURAGED
            },
            ..Default::default()
        };
        unsafe {
            let a_ptr = WebAuthNAuthenticatorGetAssertion(HWND(hwnd as *mut _), PCWSTR(rp_id.as_ptr()), &client, Some(&opts)).map_err(|e| error(e, None))?;
            let a = &*a_ptr;
            let auth_data = std::slice::from_raw_parts(a.pbAuthenticatorData, a.cbAuthenticatorData as usize).to_vec();
            let signature = std::slice::from_raw_parts(a.pbSignature, a.cbSignature as usize).to_vec();
            WebAuthNFreeAssertion(a_ptr);
            Ok(RawAssertion { auth_data, signature })
        }
    }
}

#[cfg(not(windows))]
mod imp {
    use super::*;
    const MSG: &str = "Security-key SSH keys work on Windows for now. On this system, use them through ssh-agent.";
    pub fn make_credential(_hwnd: isize, _kind: SkKind, _require_pin: bool) -> AppResult<MadeCredential> {
        Err(AppError::Invalid(MSG.into()))
    }
    pub fn assert(_hwnd: isize, _key: &SkKey, _message: &[u8]) -> AppResult<RawAssertion> {
        Err(AppError::Invalid(MSG.into()))
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use sha2::{Digest, Sha256};

    /// A software stand-in for a security key: an ordinary P-256 key that signs the
    /// same bytes a real authenticator would.
    pub struct SoftKey {
        pub signing: p256::ecdsa::SigningKey,
    }

    impl SoftKey {
        pub fn new() -> Self {
            let bytes: [u8; 32] = crate::crypto::random_array();
            Self { signing: p256::ecdsa::SigningKey::from_slice(&bytes).unwrap() }
        }

        pub fn public_key(&self) -> russh::keys::PublicKey {
            let point = self.signing.verifying_key().to_sec1_bytes();
            let ec = match EcdsaPublicKey::from_sec1_bytes(&point).unwrap() {
                EcdsaPublicKey::NistP256(p) => p,
                _ => unreachable!(),
            };
            russh::keys::PublicKey::from(russh::keys::ssh_key::public::KeyData::SkEcdsaSha2NistP256(SkEcdsaSha2NistP256::new(ec, APPLICATION)))
        }

        pub fn assert(&self, message: &[u8], counter: u32) -> RawAssertion {
            use p256::ecdsa::signature::Signer;
            let mut auth_data = Sha256::digest(APPLICATION.as_bytes()).to_vec();
            auth_data.push(FLAG_USER_PRESENCE);
            auth_data.extend_from_slice(&counter.to_be_bytes());
            let mut signed = auth_data.clone();
            signed.extend_from_slice(&Sha256::digest(message));
            let sig: p256::ecdsa::Signature = self.signing.sign(&signed);
            RawAssertion { auth_data, signature: sig.to_der().as_bytes().to_vec() }
        }
    }

    #[test]
    fn signature_blob_layout() {
        let key = SoftKey::new();
        let raw = key.assert(b"hello", 7);
        let blob = signature_blob(SkKind::Ecdsa, &raw).unwrap();
        let name = b"sk-ecdsa-sha2-nistp256@openssh.com";
        assert_eq!(&blob[4..4 + name.len()], name);
        assert_eq!(blob[blob.len() - 5], FLAG_USER_PRESENCE, "flags precede the counter");
        assert_eq!(&blob[blob.len() - 4..], &7u32.to_be_bytes());
    }

    #[test]
    fn reads_a_cose_p256_key_from_auth_data() {
        // authData with attested credential data: 37 bytes, aaguid, id length 2, id, COSE map.
        let mut ad = vec![0u8; 32];
        ad.push(0x41); // UP | AT
        ad.extend_from_slice(&[0, 0, 0, 1]);
        ad.extend_from_slice(&[0u8; 16]);
        ad.extend_from_slice(&[0, 2, 0xAA, 0xBB]);
        // {1: 2, 3: -7, -1: 1, -2: x(32), -3: y(32)}
        ad.extend_from_slice(&[0xA5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20]);
        ad.extend_from_slice(&[0x11; 32]);
        ad.extend_from_slice(&[0x22, 0x58, 0x20]);
        ad.extend_from_slice(&[0x22; 32]);
        let (x, y) = parse_attested_key(&ad).unwrap();
        assert_eq!(x, vec![0x11; 32]);
        assert_eq!(y, Some(vec![0x22; 32]));
    }

    #[test]
    fn der_signatures_with_high_bits_become_positive_mpints() {
        let der = [0x30, 0x08, 0x02, 0x02, 0x00, 0x80, 0x02, 0x02, 0x01, 0x02];
        let (r, s) = der_ecdsa(&der).unwrap();
        let mut out = Vec::new();
        put_mpint(&mut out, r);
        put_mpint(&mut out, s);
        assert_eq!(out, vec![0, 0, 0, 2, 0x00, 0x80, 0, 0, 0, 2, 0x01, 0x02]);
    }
}

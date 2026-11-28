//! Passkeys that unlock the vault, through the operating system's WebAuthn API.
//!
//! A passkey only proves who you are; to *decrypt* something it needs the PRF
//! extension (hmac-secret), which turns a salt into a secret that stays the same
//! for that one credential. That secret wraps the vault's data key (see vault.rs).
//!
//! Windows: webauthn.dll covers Windows Hello, security keys (USB/NFC) and phones
//! (the QR-code "hybrid" flow) in one dialog. Other platforms are not wired up yet.

use crate::error::{AppError, AppResult};
use zeroize::Zeroizing;

/// The relying party ID passkeys are created under.
pub const RP_ID: &str = "notley-ssh.local";

pub struct Assertion {
    pub credential_id: Vec<u8>,
    pub prf: Zeroizing<Vec<u8>>,
}

pub fn supported() -> bool {
    imp::supported()
}

/// Create a passkey that supports PRF. Returns its credential ID.
pub fn create(hwnd: isize, exclude: &[Vec<u8>]) -> AppResult<Vec<u8>> {
    imp::create(hwnd, exclude)
}

/// Ask for one of `creds` (credential ID, PRF salt) and return its PRF output.
pub fn assert(hwnd: isize, creds: &[(Vec<u8>, Vec<u8>)]) -> AppResult<Assertion> {
    imp::assert(hwnd, creds)
}

/// Remove a passkey stored by Windows Hello. Security keys and phones keep theirs.
pub fn delete_platform(credential_id: &[u8]) {
    imp::delete_platform(credential_id)
}

#[cfg(windows)]
mod imp {
    use super::*;
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64URL, Engine};
    use windows::core::{HRESULT, PCWSTR};
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Networking::WindowsWebServices::*;

    /// PRF arrived in API version 4 (make-credential and get-assertion options version 6).
    const MIN_API: u32 = 4;
    const OPTIONS_VERSION: u32 = 6;
    const TIMEOUT_MS: u32 = 120_000;
    const COSE_RS256: i32 = -257;
    const NTE_USER_CANCELLED: i32 = 0x8009_0036u32 as i32;

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(Some(0)).collect()
    }

    fn api() -> u32 {
        unsafe { WebAuthNGetApiVersionNumber() }
    }

    pub fn supported() -> bool {
        api() >= MIN_API
    }

    fn error(e: windows::core::Error) -> AppError {
        let hr: HRESULT = e.code();
        if hr.0 == NTE_USER_CANCELLED {
            return AppError::Invalid("Cancelled.".into());
        }
        let name = unsafe { WebAuthNGetErrorName(hr).to_string().unwrap_or_default() };
        let friendly = match name.as_str() {
            "NotAllowedError" => "The request was cancelled or timed out.",
            "InvalidStateError" => "That authenticator already has a passkey for this vault.",
            "NotSupportedError" => "That authenticator doesn't support what's needed.",
            _ => "",
        };
        if friendly.is_empty() {
            AppError::Invalid(format!("Windows couldn't use the passkey ({name}, {:#010x}).", hr.0))
        } else {
            AppError::Invalid(friendly.into())
        }
    }

    /// The JSON a browser would send. We don't verify signatures (the PRF output
    /// is what protects the vault), but the API requires client data.
    fn client_data(kind: &str) -> Vec<u8> {
        let challenge: [u8; 32] = crate::crypto::random_array();
        format!(
            r#"{{"type":"{kind}","challenge":"{}","origin":"https://{RP_ID}","crossOrigin":false}}"#,
            B64URL.encode(challenge)
        )
        .into_bytes()
    }

    fn require_api() -> AppResult<()> {
        if supported() {
            Ok(())
        } else {
            Err(AppError::Invalid(format!("This version of Windows can't unlock with passkeys (WebAuthn API {} < {MIN_API}). Update Windows to use them.", api())))
        }
    }

    pub fn create(hwnd: isize, exclude: &[Vec<u8>]) -> AppResult<Vec<u8>> {
        require_api()?;
        let rp_id = wide(RP_ID);
        let rp_name = wide("Notley SSH");
        let rp = WEBAUTHN_RP_ENTITY_INFORMATION {
            dwVersion: WEBAUTHN_RP_ENTITY_INFORMATION_CURRENT_VERSION,
            pwszId: PCWSTR(rp_id.as_ptr()),
            pwszName: PCWSTR(rp_name.as_ptr()),
            pwszIcon: PCWSTR::null(),
        };
        let mut user_id: [u8; 16] = crate::crypto::random_array();
        let user_name = wide("vault");
        let display = wide("Notley SSH vault");
        let user = WEBAUTHN_USER_ENTITY_INFORMATION {
            dwVersion: WEBAUTHN_USER_ENTITY_INFORMATION_CURRENT_VERSION,
            cbId: user_id.len() as u32,
            pbId: user_id.as_mut_ptr(),
            pwszName: PCWSTR(user_name.as_ptr()),
            pwszIcon: PCWSTR::null(),
            pwszDisplayName: PCWSTR(display.as_ptr()),
        };
        let mut algs = [
            WEBAUTHN_COSE_CREDENTIAL_PARAMETER {
                dwVersion: WEBAUTHN_COSE_CREDENTIAL_PARAMETER_CURRENT_VERSION,
                pwszCredentialType: WEBAUTHN_CREDENTIAL_TYPE_PUBLIC_KEY,
                lAlg: WEBAUTHN_COSE_ALGORITHM_ECDSA_P256_WITH_SHA256,
            },
            WEBAUTHN_COSE_CREDENTIAL_PARAMETER {
                dwVersion: WEBAUTHN_COSE_CREDENTIAL_PARAMETER_CURRENT_VERSION,
                pwszCredentialType: WEBAUTHN_CREDENTIAL_TYPE_PUBLIC_KEY,
                lAlg: COSE_RS256,
            },
        ];
        let params = WEBAUTHN_COSE_CREDENTIAL_PARAMETERS {
            cCredentialParameters: algs.len() as u32,
            pCredentialParameters: algs.as_mut_ptr(),
        };
        let mut cd = client_data("webauthn.create");
        let client = WEBAUTHN_CLIENT_DATA {
            dwVersion: WEBAUTHN_CLIENT_DATA_CURRENT_VERSION,
            cbClientDataJSON: cd.len() as u32,
            pbClientDataJSON: cd.as_mut_ptr(),
            pwszHashAlgId: WEBAUTHN_HASH_ALGORITHM_SHA_256,
        };
        let mut ids: Vec<Vec<u8>> = exclude.to_vec();
        let mut excluded: Vec<WEBAUTHN_CREDENTIAL> = ids
            .iter_mut()
            .map(|id| WEBAUTHN_CREDENTIAL {
                dwVersion: WEBAUTHN_CREDENTIAL_CURRENT_VERSION,
                cbId: id.len() as u32,
                pbId: id.as_mut_ptr(),
                pwszCredentialType: WEBAUTHN_CREDENTIAL_TYPE_PUBLIC_KEY,
            })
            .collect();
        let opts = WEBAUTHN_AUTHENTICATOR_MAKE_CREDENTIAL_OPTIONS {
            dwVersion: OPTIONS_VERSION,
            dwTimeoutMilliseconds: TIMEOUT_MS,
            CredentialList: WEBAUTHN_CREDENTIALS { cCredentials: excluded.len() as u32, pCredentials: excluded.as_mut_ptr() },
            dwAuthenticatorAttachment: WEBAUTHN_AUTHENTICATOR_ATTACHMENT_ANY,
            dwUserVerificationRequirement: WEBAUTHN_USER_VERIFICATION_REQUIREMENT_REQUIRED,
            dwAttestationConveyancePreference: WEBAUTHN_ATTESTATION_CONVEYANCE_PREFERENCE_NONE,
            bEnablePrf: true.into(),
            ..Default::default()
        };
        unsafe {
            let att = WebAuthNAuthenticatorMakeCredential(HWND(hwnd as *mut _), &rp, &user, &params, &client, Some(&opts)).map_err(error)?;
            let a = &*att;
            let id = std::slice::from_raw_parts(a.pbCredentialId, a.cbCredentialId as usize).to_vec();
            let prf = a.bPrfEnabled.as_bool();
            WebAuthNFreeCredentialAttestation(Some(att));
            if !prf {
                delete_platform(&id);
                return Err(AppError::Invalid(
                    "That authenticator made a passkey but can't produce an encryption key (no PRF support), so it can't unlock the vault. Try a security key such as a YubiKey, or a phone.".into(),
                ));
            }
            Ok(id)
        }
    }

    pub fn assert(hwnd: isize, creds: &[(Vec<u8>, Vec<u8>)]) -> AppResult<super::Assertion> {
        require_api()?;
        if creds.is_empty() {
            return Err(AppError::Invalid("No passkeys are set up for this vault.".into()));
        }
        let rp_id = wide(RP_ID);
        let mut ids: Vec<Vec<u8>> = creds.iter().map(|c| c.0.clone()).collect();
        let mut salts: Vec<Vec<u8>> = creds.iter().map(|c| c.1.clone()).collect();
        let mut allow: Vec<WEBAUTHN_CREDENTIAL> = ids
            .iter_mut()
            .map(|id| WEBAUTHN_CREDENTIAL {
                dwVersion: WEBAUTHN_CREDENTIAL_CURRENT_VERSION,
                cbId: id.len() as u32,
                pbId: id.as_mut_ptr(),
                pwszCredentialType: WEBAUTHN_CREDENTIAL_TYPE_PUBLIC_KEY,
            })
            .collect();
        let mut salt_structs: Vec<WEBAUTHN_HMAC_SECRET_SALT> = salts
            .iter_mut()
            .map(|s| WEBAUTHN_HMAC_SECRET_SALT { cbFirst: s.len() as u32, pbFirst: s.as_mut_ptr(), cbSecond: 0, pbSecond: std::ptr::null_mut() })
            .collect();
        // Each credential gets its own salt (PRF "evalByCredential").
        let mut per_cred: Vec<WEBAUTHN_CRED_WITH_HMAC_SECRET_SALT> = ids
            .iter_mut()
            .zip(salt_structs.iter_mut())
            .map(|(id, salt)| WEBAUTHN_CRED_WITH_HMAC_SECRET_SALT { cbCredID: id.len() as u32, pbCredID: id.as_mut_ptr(), pHmacSecretSalt: salt })
            .collect();
        let mut values = WEBAUTHN_HMAC_SECRET_SALT_VALUES {
            pGlobalHmacSalt: std::ptr::null_mut(),
            cCredWithHmacSecretSaltList: per_cred.len() as u32,
            pCredWithHmacSecretSaltList: per_cred.as_mut_ptr(),
        };
        let mut cd = client_data("webauthn.get");
        let client = WEBAUTHN_CLIENT_DATA {
            dwVersion: WEBAUTHN_CLIENT_DATA_CURRENT_VERSION,
            cbClientDataJSON: cd.len() as u32,
            pbClientDataJSON: cd.as_mut_ptr(),
            pwszHashAlgId: WEBAUTHN_HASH_ALGORITHM_SHA_256,
        };
        let opts = WEBAUTHN_AUTHENTICATOR_GET_ASSERTION_OPTIONS {
            dwVersion: OPTIONS_VERSION,
            dwTimeoutMilliseconds: TIMEOUT_MS,
            CredentialList: WEBAUTHN_CREDENTIALS { cCredentials: allow.len() as u32, pCredentials: allow.as_mut_ptr() },
            dwAuthenticatorAttachment: WEBAUTHN_AUTHENTICATOR_ATTACHMENT_ANY,
            dwUserVerificationRequirement: WEBAUTHN_USER_VERIFICATION_REQUIREMENT_REQUIRED,
            pHmacSecretSaltValues: &mut values,
            ..Default::default()
        };
        unsafe {
            let a_ptr = WebAuthNAuthenticatorGetAssertion(HWND(hwnd as *mut _), PCWSTR(rp_id.as_ptr()), &client, Some(&opts)).map_err(error)?;
            let a = &*a_ptr;
            let credential_id = std::slice::from_raw_parts(a.Credential.pbId, a.Credential.cbId as usize).to_vec();
            let prf = if a.pHmacSecret.is_null() || (*a.pHmacSecret).pbFirst.is_null() {
                None
            } else {
                let h = &*a.pHmacSecret;
                Some(Zeroizing::new(std::slice::from_raw_parts(h.pbFirst, h.cbFirst as usize).to_vec()))
            };
            WebAuthNFreeAssertion(a_ptr);
            let prf = prf.ok_or_else(|| AppError::Invalid("The passkey signed in but returned no encryption key (no PRF support).".into()))?;
            Ok(super::Assertion { credential_id, prf })
        }
    }

    pub fn delete_platform(credential_id: &[u8]) {
        unsafe {
            let _ = WebAuthNDeletePlatformCredential(credential_id);
        }
    }

    #[cfg(test)]
    mod tests {
        #[test]
        fn webauthn_dll_loads() {
            // Doesn't prompt; just proves the API is reachable on this machine.
            let v = super::api();
            println!("WebAuthn API version {v}, PRF supported: {}", super::supported());
            assert!(v >= 1);
        }
    }
}

#[cfg(not(windows))]
mod imp {
    use super::*;

    const MSG: &str = "Unlocking with a passkey is available on Windows for now.";

    pub fn supported() -> bool {
        false
    }
    pub fn create(_hwnd: isize, _exclude: &[Vec<u8>]) -> AppResult<Vec<u8>> {
        Err(AppError::Invalid(MSG.into()))
    }
    pub fn assert(_hwnd: isize, _creds: &[(Vec<u8>, Vec<u8>)]) -> AppResult<Assertion> {
        Err(AppError::Invalid(MSG.into()))
    }
    pub fn delete_platform(_credential_id: &[u8]) {}
}

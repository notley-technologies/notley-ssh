//! SSH key generation, import and export.
//!
//! Keys are stored in the vault as OpenSSH private keys, sealed with the vault's
//! secrets key. Imported keys protected by a passphrase are decrypted once at
//! import time; from then on the vault's encryption protects them.

use crate::error::{AppError, AppResult};
use crate::vault::{new_id, now, KeyEntry, KeyView};
use russh::keys::ssh_key::{
    private::{KeypairData, RsaKeypair},
    HashAlg, LineEnding, PrivateKey,
};
use russh::keys::{Algorithm, EcdsaCurve};
use serde::Serialize;
use std::path::PathBuf;
use zeroize::Zeroizing;

pub fn view(k: &KeyEntry) -> KeyView {
    KeyView {
        id: k.id.clone(),
        name: k.name.clone(),
        algorithm: k.algorithm.clone(),
        public_key: k.public_key.clone(),
        fingerprint: k.fingerprint.clone(),
        comment: k.comment.clone(),
        source: k.source.clone(),
        created: k.created,
    }
}

pub fn algorithm_label(key: &PrivateKey) -> String {
    match key.algorithm() {
        Algorithm::Ed25519 => "ED25519".into(),
        Algorithm::Rsa { .. } => match key.key_data() {
            KeypairData::Rsa(rsa) => format!("RSA {}", rsa.public().n().as_positive_bytes().map(|b| b.len() * 8).unwrap_or(0)),
            _ => "RSA".into(),
        },
        Algorithm::Ecdsa { curve } => format!("ECDSA {}", curve.as_str().trim_start_matches("nist").to_uppercase()),
        Algorithm::SkEcdsaSha2NistP256 => "ECDSA-SK (security key)".into(),
        Algorithm::SkEd25519 => "ED25519-SK (security key)".into(),
        other => other.as_str().to_string(),
    }
}

pub fn generate(kind: &str, comment: &str) -> AppResult<PrivateKey> {
    let mut rng = rand::rng();
    let mut key = match kind {
        "ed25519" => PrivateKey::random(&mut rng, Algorithm::Ed25519)?,
        "ecdsa-p256" => PrivateKey::random(&mut rng, Algorithm::Ecdsa { curve: EcdsaCurve::NistP256 })?,
        "ecdsa-p384" => PrivateKey::random(&mut rng, Algorithm::Ecdsa { curve: EcdsaCurve::NistP384 })?,
        "rsa-3072" | "rsa-4096" => {
            let bits = if kind == "rsa-4096" { 4096 } else { 3072 };
            let kp = RsaKeypair::random(&mut rng, bits)?;
            PrivateKey::new(KeypairData::from(kp), comment)?
        }
        _ => return Err(AppError::Invalid(format!("Unknown key type: {kind}"))),
    };
    key.set_comment(comment);
    Ok(key)
}

/// Decode a private key in OpenSSH, PKCS#8 or PKCS#1 PEM format.
pub fn decode(text: &str, passphrase: Option<&str>) -> AppResult<PrivateKey> {
    let passphrase = passphrase.filter(|p| !p.is_empty());
    if passphrase.is_none() && is_encrypted(text) {
        return Err(AppError::PassphraseRequired);
    }
    match russh::keys::decode_secret_key(text, passphrase) {
        Ok(k) => Ok(k),
        Err(e) => {
            let msg = e.to_string();
            if passphrase.is_some() && (msg.contains("crypt") || msg.contains("pass") || msg.contains("Crypto")) {
                Err(AppError::Invalid("That passphrase is not correct.".into()))
            } else if passphrase.is_none() && msg.to_lowercase().contains("encrypt") {
                Err(AppError::PassphraseRequired)
            } else if passphrase.is_some() {
                Err(AppError::Invalid(format!("Couldn't decrypt the key: {msg}")))
            } else {
                Err(AppError::Invalid(format!("That doesn't look like a private key: {msg}")))
            }
        }
    }
}

fn is_encrypted(text: &str) -> bool {
    if text.contains("ENCRYPTED") {
        return true;
    }
    PrivateKey::from_openssh(text.trim()).map(|k| k.is_encrypted()).unwrap_or(false)
}

pub fn to_entry(
    key: &PrivateKey,
    name: &str,
    source: &str,
    seal: impl FnOnce(&str, &str) -> AppResult<crate::crypto::Sealed>,
) -> AppResult<KeyEntry> {
    let id = new_id();
    let pem = key.to_openssh(LineEnding::LF)?;
    let public = key.public_key();
    Ok(KeyEntry {
        secret: seal(pem.as_str(), &format!("key:{id}"))?,
        id,
        name: name.to_string(),
        algorithm: algorithm_label(key),
        public_key: public.to_openssh()?,
        fingerprint: public.fingerprint(HashAlg::Sha256).to_string(),
        comment: key.comment().to_string(),
        source: source.to_string(),
        created: now(),
    })
}

/// Write a private key to disk, encrypted with `passphrase` if one is given.
pub fn export_private(pem: &str, path: &PathBuf, passphrase: Option<&str>) -> AppResult<()> {
    let key = PrivateKey::from_openssh(pem)?;
    let out: Zeroizing<String> = match passphrase.filter(|p| !p.is_empty()) {
        Some(pass) => key.encrypt(&mut rand::rng(), pass)?.to_openssh(LineEnding::LF)?,
        None => key.to_openssh(LineEnding::LF)?,
    };
    std::fs::write(path, out.as_bytes())?;
    crate::vault::restrict_permissions(path);
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FoundKey {
    pub path: String,
    pub name: String,
    pub encrypted: bool,
    pub algorithm: String,
    pub fingerprint: String,
}

/// Find private keys in ~/.ssh so they can be imported in one click.
pub fn scan_ssh_dir() -> Vec<FoundKey> {
    let Some(dir) = dirs::home_dir().map(|h| h.join(".ssh")) else { return vec![] };
    let Ok(entries) = std::fs::read_dir(&dir) else { return vec![] };
    let mut found = vec![];
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = entry.metadata() else { continue };
        if !meta.is_file() || meta.len() > 64 * 1024 {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(&path) else { continue };
        if !text.contains("PRIVATE KEY-----") {
            continue;
        }
        let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        let (algorithm, fingerprint, encrypted) = match PrivateKey::from_openssh(text.trim()) {
            Ok(k) => (
                algorithm_label(&k),
                k.public_key().fingerprint(HashAlg::Sha256).to_string(),
                k.is_encrypted(),
            ),
            Err(_) => {
                let encrypted = text.contains("ENCRYPTED");
                match (!encrypted).then(|| russh::keys::decode_secret_key(&text, None)).and_then(Result::ok) {
                    Some(k) => (
                        algorithm_label(&k),
                        k.public_key().fingerprint(HashAlg::Sha256).to_string(),
                        false,
                    ),
                    None => ("PEM".into(), String::new(), encrypted),
                }
            }
        };
        found.push(FoundKey {
            path: path.display().to_string(),
            name,
            encrypted,
            algorithm,
            fingerprint,
        });
    }
    found.sort_by(|a, b| a.name.cmp(&b.name));
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generate_and_roundtrip_with_passphrase() {
        for kind in ["ed25519", "ecdsa-p256"] {
            let k = generate(kind, "test@notley").unwrap();
            let pem = k.to_openssh(LineEnding::LF).unwrap();
            let dir = std::env::temp_dir().join(format!("notley-key-{}", new_id()));
            export_private(&pem, &dir, Some("pass phrase")).unwrap();
            let text = std::fs::read_to_string(&dir).unwrap();
            assert!(matches!(decode(&text, None), Err(AppError::PassphraseRequired)));
            let back = decode(&text, Some("pass phrase")).unwrap();
            assert_eq!(back.public_key().key_data(), k.public_key().key_data());
            let _ = std::fs::remove_file(dir);
        }
    }
}

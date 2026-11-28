//! The encrypted vault: hosts, credentials, SSH keys, known hosts and command
//! history, stored in one file.
//!
//! File layout (JSON):
//!   { format, version, kdf: {argon2id params + salt},
//!     dek:  XChaCha20-Poly1305(KEK, DEK)            aad = "notley-vault/dek/v1"
//!     data: XChaCha20-Poly1305(DEK, vault JSON)     aad = "notley-vault/data/v1" }
//!
//! Inside the decrypted JSON, passwords and private keys are sealed a second
//! time with a subkey derived from the DEK and bound to their item id. They are
//! only unsealed at the moment a connection needs them, and never leave Rust.

use crate::secmem::ProtectedKey;
use crate::crypto::{self, Key, KdfParams, Sealed};
use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use zeroize::Zeroizing;

const FORMAT: &str = "notley-vault";
const VERSION: u32 = 1;
const AAD_DEK: &[u8] = b"notley-vault/dek/v1";
const AAD_DATA: &[u8] = b"notley-vault/data/v1";
const HISTORY_LIMIT: usize = 1000;

pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

#[derive(Serialize, Deserialize)]
struct VaultFile {
    format: String,
    version: u32,
    kdf: KdfParams,
    dek: Sealed,
    data: Sealed,
    /// Extra copies of the data key, each wrapped with a key from a passkey's PRF output.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    passkeys: Vec<PasskeyWrap>,
}

/// A passkey that can unlock the vault. Nothing here is secret on its own: the
/// wrapping key only exists when the authenticator evaluates PRF over `salt`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PasskeyWrap {
    pub id: String,
    pub name: String,
    /// WebAuthn credential ID, base64.
    pub credential_id: String,
    pub rp_id: String,
    /// PRF input, base64 (32 random bytes).
    pub salt: String,
    pub dek: Sealed,
    pub created: u64,
    #[serde(default)]
    pub last_used: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PasskeyView {
    pub id: String,
    pub name: String,
    pub created: u64,
    pub last_used: Option<u64>,
}

const AAD_PASSKEY_DEK: &[u8] = b"notley-vault/dek/passkey/v1";

/// The key that wraps the data key for one passkey: HKDF over the PRF output,
/// bound to the credential ID.
fn passkey_kek(prf: &[u8], credential_id: &str) -> Key {
    let hk = hkdf::Hkdf::<sha2::Sha256>::new(Some(b"notley-ssh/passkey"), prf);
    let mut out = Zeroizing::new([0u8; crypto::KEY_LEN]);
    hk.expand(format!("notley-vault/passkey-kek/v1:{credential_id}").as_bytes(), out.as_mut())
        .expect("32 bytes is a valid HKDF-SHA256 output length");
    out
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum AuthMethod {
    /// Ask for a password when connecting.
    #[default]
    Ask,
    /// Use a saved credential (username + password).
    Password,
    /// Use an SSH key from the vault.
    Key,
    /// Use keys held by the system SSH agent (OpenSSH agent, Pageant).
    Agent,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForwardSpec {
    #[serde(default)]
    pub id: String,
    /// "local" (-L), "remote" (-R) or "dynamic" (-D, SOCKS5).
    pub kind: String,
    #[serde(default = "default_bind")]
    pub bind_address: String,
    pub bind_port: u16,
    #[serde(default)]
    pub dest_host: String,
    #[serde(default)]
    pub dest_port: u16,
    #[serde(default = "yes")]
    pub auto_start: bool,
    #[serde(default)]
    pub label: String,
}

fn default_bind() -> String {
    "127.0.0.1".into()
}

fn yes() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snippet {
    #[serde(default)]
    pub id: String,
    pub name: String,
    pub command: String,
    /// Press Enter after sending.
    #[serde(default)]
    pub run: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Host {
    #[serde(default)]
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub group: String,
    pub address: String,
    pub port: u16,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub auth: AuthMethod,
    #[serde(default)]
    pub credential_id: Option<String>,
    #[serde(default)]
    pub key_id: Option<String>,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub created: u64,
    #[serde(default)]
    pub last_used: Option<u64>,
    /// Connect through this saved host first (ProxyJump).
    #[serde(default)]
    pub jump_host_id: Option<String>,
    #[serde(default)]
    pub forwards: Vec<ForwardSpec>,
    /// Typed into the shell after login, one line at a time.
    #[serde(default)]
    pub startup: String,
    /// Production hosts get a red marker, and pastes, snippets and broadcast to them ask first.
    #[serde(default)]
    pub production: bool,
    /// Run the shell inside tmux on the server, so it survives disconnects.
    #[serde(default)]
    pub tmux: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Credential {
    pub id: String,
    pub name: String,
    pub username: String,
    pub secret: Option<Sealed>,
    pub created: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CredentialView {
    pub id: String,
    pub name: String,
    pub username: String,
    pub has_password: bool,
    pub created: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyEntry {
    pub id: String,
    pub name: String,
    pub algorithm: String,
    pub public_key: String,
    pub fingerprint: String,
    pub comment: String,
    pub source: String,
    pub created: u64,
    /// OpenSSH-format private key, sealed.
    pub secret: Sealed,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyView {
    pub id: String,
    pub name: String,
    pub algorithm: String,
    pub public_key: String,
    pub fingerprint: String,
    pub comment: String,
    pub source: String,
    pub created: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KnownHost {
    pub host: String,
    pub port: u16,
    pub algorithm: String,
    pub fingerprint: String,
    pub public_key: String,
    pub added: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultData {
    #[serde(default)]
    pub hosts: Vec<Host>,
    #[serde(default)]
    pub credentials: Vec<Credential>,
    #[serde(default)]
    pub keys: Vec<KeyEntry>,
    #[serde(default)]
    pub known_hosts: Vec<KnownHost>,
    #[serde(default)]
    pub history: HashMap<String, Vec<String>>,
    #[serde(default)]
    pub snippets: Vec<Snippet>,
    /// Open tabs and layouts, restored at next unlock (JSON from the UI).
    #[serde(default)]
    pub workspace: Option<String>,
    #[serde(default)]
    pub ai_providers: Vec<AiProvider>,
}

/// An AI provider; the API key is sealed like any other secret.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProvider {
    #[serde(flatten)]
    pub settings: crate::ai::ProviderSettings,
    #[serde(default)]
    pub secret: Option<Sealed>,
}

struct Unlocked {
    kdf: KdfParams,
    wrapped_dek: Sealed,
    passkeys: Vec<PasskeyWrap>,
    /// Held encrypted in memory and pinned out of the page file (see secmem).
    dek: ProtectedKey,
    secrets_key: ProtectedKey,
    data: VaultData,
}

pub struct Vault {
    path: PathBuf,
    inner: Mutex<Option<Unlocked>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultStatus {
    pub exists: bool,
    pub unlocked: bool,
    pub path: String,
}

impl Vault {
    pub fn new(path: PathBuf) -> Self {
        Vault {
            path,
            inner: Mutex::new(None),
        }
    }

    pub fn status(&self) -> VaultStatus {
        VaultStatus {
            exists: self.path.exists(),
            unlocked: self.inner.lock().unwrap().is_some(),
            path: self.path.display().to_string(),
        }
    }

    pub fn create(&self, password: &str) -> AppResult<()> {
        if self.path.exists() {
            return Err(AppError::VaultExists);
        }
        check_password_strength(password)?;
        let kdf = KdfParams::new_default();
        let kek = crypto::derive_kek(password, &kdf)?;
        let dek = crypto::random_key();
        let wrapped_dek = crypto::seal(&kek, dek.as_ref(), AAD_DEK)?;
        let secrets_key = ProtectedKey::new(crypto::subkey(&dek, "notley-vault/secrets/v1"));
        let dek = ProtectedKey::new(dek);
        let unlocked = Unlocked {
            kdf,
            wrapped_dek,
            dek,
            secrets_key,
            data: VaultData::default(),
            passkeys: vec![],
        };
        write_file(&self.path, &unlocked)?;
        *self.inner.lock().unwrap() = Some(unlocked);
        Ok(())
    }

    pub fn unlock(&self, password: &str) -> AppResult<()> {
        let text = std::fs::read_to_string(&self.path)?;
        let file: VaultFile = serde_json::from_str(&text)?;
        if file.format != FORMAT || file.version > VERSION {
            return Err(AppError::Corrupt);
        }
        let kek = crypto::derive_kek(password, &file.kdf)?;
        let dek_bytes = crypto::open(&kek, &file.dek, AAD_DEK)?;
        if dek_bytes.len() != crypto::KEY_LEN {
            return Err(AppError::Corrupt);
        }
        let mut dek = Zeroizing::new([0u8; crypto::KEY_LEN]);
        dek.copy_from_slice(&dek_bytes);
        // A wrong password already failed above; a failure here means tampering.
        let json = crypto::open(&dek, &file.data, AAD_DATA).map_err(|_| AppError::Corrupt)?;
        let data: VaultData = serde_json::from_slice(&json)?;
        let secrets_key = ProtectedKey::new(crypto::subkey(&dek, "notley-vault/secrets/v1"));
        let dek = ProtectedKey::new(dek);
        *self.inner.lock().unwrap() = Some(Unlocked {
            kdf: file.kdf,
            wrapped_dek: file.dek,
            passkeys: file.passkeys,
            dek,
            secrets_key,
            data,
        });
        Ok(())
    }

    /// Copy the encrypted vault file. The copy needs the master password to open.
    pub fn backup(&self, to: &std::path::Path) -> AppResult<()> {
        self.read(|_| ())?;
        std::fs::copy(&self.path, to)?;
        Ok(())
    }

    /// Replace this vault with a backup, after proving the password opens it.
    pub fn restore(&self, from: &std::path::Path, password: &str) -> AppResult<()> {
        let probe = Vault::new(from.to_path_buf());
        probe.unlock(password)?;
        drop(probe);
        if self.path.exists() {
            std::fs::copy(&self.path, self.path.with_extension("before-restore"))?;
        }
        std::fs::copy(from, &self.path)?;
        self.lock();
        self.unlock(password)
    }

    /// Passkeys enrolled for this vault, from the file header (works while locked).
    pub fn passkey_wraps(&self) -> AppResult<Vec<PasskeyWrap>> {
        if let Some(u) = self.inner.lock().unwrap().as_ref() {
            return Ok(u.passkeys.clone());
        }
        if !self.path.exists() {
            return Ok(vec![]);
        }
        let file: VaultFile = serde_json::from_str(&std::fs::read_to_string(&self.path)?)?;
        Ok(file.passkeys)
    }

    pub fn list_passkeys(&self) -> AppResult<Vec<PasskeyView>> {
        Ok(self
            .passkey_wraps()?
            .into_iter()
            .map(|p| PasskeyView { id: p.id, name: p.name, created: p.created, last_used: p.last_used })
            .collect())
    }

    /// Wrap the data key for a new passkey. `prf` is the authenticator's PRF output for `salt`.
    pub fn add_passkey(&self, name: &str, credential_id: &[u8], rp_id: &str, salt: &[u8], prf: &[u8]) -> AppResult<PasskeyView> {
        use base64::{engine::general_purpose::STANDARD as B64, Engine};
        if prf.len() < 32 {
            return Err(AppError::Invalid("The passkey returned too little key material.".into()));
        }
        let mut guard = self.inner.lock().unwrap();
        let u = guard.as_mut().ok_or(AppError::Locked)?;
        let cred = B64.encode(credential_id);
        let kek = passkey_kek(prf, &cred);
        let wrap = PasskeyWrap {
            id: new_id(),
            name: if name.trim().is_empty() { "Passkey".into() } else { name.trim().to_string() },
            credential_id: cred.clone(),
            rp_id: rp_id.to_string(),
            salt: B64.encode(salt),
            dek: crypto::seal(&kek, u.dek.reveal().as_ref(), AAD_PASSKEY_DEK)?,
            created: now(),
            last_used: None,
        };
        let view = PasskeyView { id: wrap.id.clone(), name: wrap.name.clone(), created: wrap.created, last_used: None };
        u.passkeys.retain(|p| p.credential_id != cred);
        u.passkeys.push(wrap);
        write_file(&self.path, u)?;
        Ok(view)
    }

    /// Remove a passkey. Returns its credential ID so the caller can delete it from the OS too.
    pub fn remove_passkey(&self, id: &str) -> AppResult<Option<Vec<u8>>> {
        use base64::{engine::general_purpose::STANDARD as B64, Engine};
        let mut guard = self.inner.lock().unwrap();
        let u = guard.as_mut().ok_or(AppError::Locked)?;
        let found = u.passkeys.iter().find(|p| p.id == id).map(|p| B64.decode(&p.credential_id).unwrap_or_default());
        u.passkeys.retain(|p| p.id != id);
        write_file(&self.path, u)?;
        Ok(found)
    }

    /// Unlock with a passkey's PRF output.
    pub fn unlock_with_passkey(&self, credential_id: &[u8], prf: &[u8]) -> AppResult<()> {
        use base64::{engine::general_purpose::STANDARD as B64, Engine};
        let text = std::fs::read_to_string(&self.path)?;
        let mut file: VaultFile = serde_json::from_str(&text)?;
        if file.format != FORMAT || file.version > VERSION {
            return Err(AppError::Corrupt);
        }
        let cred = B64.encode(credential_id);
        let idx = file
            .passkeys
            .iter()
            .position(|p| p.credential_id == cred)
            .ok_or_else(|| AppError::Invalid("That passkey isn't set up for this vault.".into()))?;
        let kek = passkey_kek(prf, &cred);
        let dek_bytes = crypto::open(&kek, &file.passkeys[idx].dek, AAD_PASSKEY_DEK)
            .map_err(|_| AppError::Invalid("That passkey couldn't unlock the vault.".into()))?;
        if dek_bytes.len() != crypto::KEY_LEN {
            return Err(AppError::Corrupt);
        }
        let mut dek = Zeroizing::new([0u8; crypto::KEY_LEN]);
        dek.copy_from_slice(&dek_bytes);
        let json = crypto::open(&dek, &file.data, AAD_DATA).map_err(|_| AppError::Corrupt)?;
        let data: VaultData = serde_json::from_slice(&json)?;
        file.passkeys[idx].last_used = Some(now());
        let unlocked = Unlocked {
            kdf: file.kdf,
            wrapped_dek: file.dek,
            passkeys: file.passkeys,
            secrets_key: ProtectedKey::new(crypto::subkey(&dek, "notley-vault/secrets/v1")),
            dek: ProtectedKey::new(dek),
            data,
        };
        let _ = write_file(&self.path, &unlocked);
        *self.inner.lock().unwrap() = Some(unlocked);
        Ok(())
    }

    pub fn lock(&self) {
        // Dropping `Unlocked` zeroizes the keys.
        *self.inner.lock().unwrap() = None;
    }

    /// Check the master password without changing anything (for sensitive actions).
    pub fn verify_password(&self, password: &str) -> AppResult<()> {
        let text = std::fs::read_to_string(&self.path)?;
        let file: VaultFile = serde_json::from_str(&text)?;
        let kek = crypto::derive_kek(password, &file.kdf)?;
        crypto::open(&kek, &file.dek, AAD_DEK).map(|_| ())
    }

    pub fn change_password(&self, current: &str, new: &str) -> AppResult<()> {
        check_password_strength(new)?;
        // Verify the current password against the file on disk.
        let text = std::fs::read_to_string(&self.path)?;
        let file: VaultFile = serde_json::from_str(&text)?;
        let old_kek = crypto::derive_kek(current, &file.kdf)?;
        crypto::open(&old_kek, &file.dek, AAD_DEK)?;

        let kdf = KdfParams::new_default();
        let kek = crypto::derive_kek(new, &kdf)?;
        let mut guard = self.inner.lock().unwrap();
        let u = guard.as_mut().ok_or(AppError::Locked)?;
        u.wrapped_dek = crypto::seal(&kek, u.dek.reveal().as_ref(), AAD_DEK)?;
        u.kdf = kdf;
        write_file(&self.path, u)
    }

    /// Run `f` against the decrypted data without saving.
    pub fn read<T>(&self, f: impl FnOnce(&VaultData) -> T) -> AppResult<T> {
        let guard = self.inner.lock().unwrap();
        let u = guard.as_ref().ok_or(AppError::Locked)?;
        Ok(f(&u.data))
    }

    /// Run `f` against the decrypted data, then encrypt and save the vault.
    pub fn write<T>(
        &self,
        f: impl FnOnce(&mut VaultData, &SecretSealer) -> AppResult<T>,
    ) -> AppResult<T> {
        let mut guard = self.inner.lock().unwrap();
        let u = guard.as_mut().ok_or(AppError::Locked)?;
        let secrets_key = u.secrets_key.reveal();
        let sealer = SecretSealer(&secrets_key);
        let out = f(&mut u.data, &sealer)?;
        write_file(&self.path, u)?;
        Ok(out)
    }

    /// Unseal a secret. The plaintext is wiped when the returned value drops.
    pub fn unseal(&self, sealed: &Sealed, aad: &str) -> AppResult<Zeroizing<String>> {
        let guard = self.inner.lock().unwrap();
        let u = guard.as_ref().ok_or(AppError::Locked)?;
        let bytes = crypto::open(&u.secrets_key.reveal(), sealed, aad.as_bytes()).map_err(|_| AppError::Corrupt)?;
        let s = std::str::from_utf8(&bytes).map_err(|_| AppError::Corrupt)?;
        Ok(Zeroizing::new(s.to_owned()))
    }

    pub fn credential_password(&self, id: &str) -> AppResult<Option<(String, Zeroizing<String>)>> {
        let cred = self.read(|d| d.credentials.iter().find(|c| c.id == id).cloned())?;
        let Some(cred) = cred else { return Ok(None) };
        let Some(secret) = &cred.secret else {
            return Ok(Some((cred.username, Zeroizing::new(String::new()))));
        };
        let pw = self.unseal(secret, &format!("credential:{}", cred.id))?;
        Ok(Some((cred.username, pw)))
    }

    pub fn key_pem(&self, id: &str) -> AppResult<Option<Zeroizing<String>>> {
        let key = self.read(|d| d.keys.iter().find(|k| k.id == id).cloned())?;
        let Some(key) = key else { return Ok(None) };
        Ok(Some(self.unseal(&key.secret, &format!("key:{}", key.id))?))
    }

    pub fn add_history(&self, host_key: &str, command: &str) -> AppResult<()> {
        let command = command.trim();
        if command.is_empty() || command.len() > 4096 {
            return Ok(());
        }
        self.write(|d, _| {
            let list = d.history.entry(host_key.to_string()).or_default();
            list.retain(|c| c != command);
            list.push(command.to_string());
            if list.len() > HISTORY_LIMIT {
                let extra = list.len() - HISTORY_LIMIT;
                list.drain(0..extra);
            }
            Ok(())
        })
    }
}

/// Seals secrets with the vault's secrets subkey, bound to an id.
pub struct SecretSealer<'a>(&'a Key);

impl SecretSealer<'_> {
    pub fn seal(&self, plaintext: &str, aad: &str) -> AppResult<Sealed> {
        crypto::seal(self.0, plaintext.as_bytes(), aad.as_bytes())
    }
}

fn check_password_strength(pw: &str) -> AppResult<()> {
    if pw.chars().count() < 8 {
        return Err(AppError::Invalid(
            "Use at least 8 characters for the master password.".into(),
        ));
    }
    Ok(())
}

fn write_file(path: &PathBuf, u: &Unlocked) -> AppResult<()> {
    let json = Zeroizing::new(serde_json::to_vec(&u.data).map_err(|_| AppError::Corrupt)?);
    let file = VaultFile {
        format: FORMAT.into(),
        version: VERSION,
        kdf: u.kdf.clone(),
        dek: u.wrapped_dek.clone(),
        data: crypto::seal(&u.dek.reveal(), &json, AAD_DATA)?,
        passkeys: u.passkeys.clone(),
    };
    let text = serde_json::to_string_pretty(&file).map_err(|_| AppError::Corrupt)?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    // Write to a temp file and rename, so a crash never leaves a half-written vault.
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, text)?;
    restrict_permissions(&tmp);
    std::fs::rename(&tmp, path)?;
    Ok(())
}

#[cfg(unix)]
pub fn restrict_permissions(path: &std::path::Path) {
    use std::os::unix::fs::PermissionsExt;
    let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
}

#[cfg(not(unix))]
pub fn restrict_permissions(_path: &std::path::Path) {}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_path(name: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!("notley-test-{}-{name}.ntv", new_id()));
        let _ = std::fs::remove_file(&p);
        p
    }

    #[test]
    fn create_unlock_and_change_password() {
        let path = temp_path("vault");
        let v = Vault::new(path.clone());
        v.create("correct horse").unwrap();
        v.write(|d, s| {
            d.credentials.push(Credential {
                id: "c1".into(),
                name: "prod".into(),
                username: "root".into(),
                secret: Some(s.seal("s3cret", "credential:c1")?),
                created: 0,
            });
            Ok(())
        })
        .unwrap();
        v.lock();
        assert!(matches!(v.unlock("wrong password"), Err(AppError::BadPassword)));
        v.unlock("correct horse").unwrap();
        let (user, pw) = v.credential_password("c1").unwrap().unwrap();
        assert_eq!(user, "root");
        assert_eq!(pw.as_str(), "s3cret");

        v.change_password("correct horse", "battery staple").unwrap();
        v.lock();
        assert!(v.unlock("correct horse").is_err());
        v.unlock("battery staple").unwrap();
        assert_eq!(v.credential_password("c1").unwrap().unwrap().1.as_str(), "s3cret");
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn passkey_unlocks_and_survives_password_change() {
        let path = temp_path("passkey");
        let v = Vault::new(path.clone());
        v.create("correct horse").unwrap();
        v.write(|d, s| {
            d.credentials.push(Credential { id: "c1".into(), name: "x".into(), username: "root".into(), secret: Some(s.seal("pw", "credential:c1")?), created: 0 });
            Ok(())
        })
        .unwrap();
        // Stand-ins for what an authenticator returns.
        let cred = b"credential-id-1";
        let prf = [7u8; 32];
        v.add_passkey("YubiKey", cred, "notley-ssh.local", &[1u8; 32], &prf).unwrap();
        v.lock();

        // Wrong PRF output (a different authenticator, or a different salt) fails.
        assert!(v.unlock_with_passkey(cred, &[8u8; 32]).is_err());
        assert!(v.unlock_with_passkey(b"unknown", &prf).is_err());
        v.unlock_with_passkey(cred, &prf).unwrap();
        assert_eq!(v.credential_password("c1").unwrap().unwrap().1.as_str(), "pw");
        assert!(v.list_passkeys().unwrap()[0].last_used.is_some());

        // Changing the master password re-wraps the data key; passkeys keep working.
        v.change_password("correct horse", "battery staple").unwrap();
        v.lock();
        v.unlock_with_passkey(cred, &prf).unwrap();
        // And the file holds no PRF output or data key in the clear.
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(!text.contains("BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc"));
        let id = v.list_passkeys().unwrap()[0].id.clone();
        assert_eq!(v.remove_passkey(&id).unwrap().unwrap(), cred.to_vec());
        v.lock();
        assert!(v.unlock_with_passkey(cred, &prf).is_err());
        v.unlock("battery staple").unwrap();
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn vault_file_has_no_plaintext() {
        let path = temp_path("plain");
        let v = Vault::new(path.clone());
        v.create("correct horse").unwrap();
        v.write(|d, _| {
            d.hosts.push(Host {
                id: "h1".into(),
                name: "very-secret-hostname".into(),
                group: String::new(),
                address: "10.1.2.3".into(),
                port: 22,
                username: "root".into(),
                auth: AuthMethod::Ask,
                credential_id: None,
                key_id: None,
                color: None,
                notes: String::new(),
                created: 0,
                last_used: None,
                jump_host_id: None,
                forwards: vec![],
                startup: String::new(),
                production: false,
                tmux: false,
            });
            Ok(())
        })
        .unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(!text.contains("very-secret-hostname"));
        assert!(!text.contains("10.1.2.3"));
        let _ = std::fs::remove_file(path);
    }
}

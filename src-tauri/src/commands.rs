//! Tauri commands. Secrets (passwords, private keys) flow in, never out: the
//! frontend only ever receives metadata views.

use crate::error::{AppError, AppResult};
use crate::keys;
use crate::ssh::{ConnectRequest, ExecResult, PromptReply, SessionEvent, SshManager};
use crate::vault::{new_id, now, Credential, CredentialView, Host, KeyView, KnownHost, Vault, VaultStatus};
use serde::Deserialize;
use std::path::PathBuf;
use std::sync::Arc;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Manager, State};

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> AppResult<T> + Send + 'static) -> AppResult<T> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| AppError::Invalid(e.to_string()))?
}

// ---------- vault ----------

#[tauri::command]
pub fn vault_status(vault: State<'_, Arc<Vault>>) -> VaultStatus {
    vault.status()
}

#[tauri::command]
pub async fn vault_create(app: AppHandle, password: String) -> AppResult<()> {
    blocking(move || app.state::<Arc<Vault>>().create(&password)).await
}

#[tauri::command]
pub async fn vault_unlock(app: AppHandle, password: String) -> AppResult<()> {
    blocking(move || app.state::<Arc<Vault>>().unlock(&password)).await
}

#[tauri::command]
pub fn vault_lock(vault: State<'_, Arc<Vault>>) {
    vault.lock()
}

/// Whether this build knows where to look for updates (plugins.updater.endpoints).
#[tauri::command]
pub fn update_feed_configured(app: AppHandle) -> bool {
    app.config()
        .plugins
        .0
        .get("updater")
        .and_then(|u| u.get("endpoints"))
        .and_then(|e| e.as_array())
        .is_some_and(|e| !e.is_empty())
}

/// Whether to lock the vault when Windows locks.
#[tauri::command]
pub fn set_lock_with_os(enabled: bool) {
    crate::harden::LOCK_WITH_OS.store(enabled, std::sync::atomic::Ordering::Relaxed);
}

#[tauri::command]
pub async fn vault_change_password(app: AppHandle, current: String, new: String) -> AppResult<()> {
    blocking(move || app.state::<Arc<Vault>>().change_password(&current, &new)).await
}

// ---------- hosts ----------

#[tauri::command]
pub fn host_list(vault: State<'_, Arc<Vault>>) -> AppResult<Vec<Host>> {
    vault.read(|d| d.hosts.clone())
}

#[tauri::command]
pub fn host_save(vault: State<'_, Arc<Vault>>, mut host: Host) -> AppResult<Host> {
    if host.address.trim().is_empty() {
        return Err(AppError::Invalid("Enter a host name or IP address.".into()));
    }
    host.address = host.address.trim().to_string();
    host.username = host.username.trim().to_string();
    if host.name.trim().is_empty() {
        host.name = host.address.clone();
    }
    if host.port == 0 {
        host.port = 22;
    }
    vault.write(move |d, _| {
        if host.id.is_empty() {
            host.id = new_id();
            host.created = now();
            d.hosts.push(host.clone());
        } else if let Some(h) = d.hosts.iter_mut().find(|h| h.id == host.id) {
            host.created = h.created;
            host.last_used = h.last_used;
            *h = host.clone();
        } else {
            d.hosts.push(host.clone());
        }
        Ok(host)
    })
}

#[tauri::command]
pub fn host_delete(vault: State<'_, Arc<Vault>>, id: String) -> AppResult<()> {
    vault.write(|d, _| {
        d.hosts.retain(|h| h.id != id);
        Ok(())
    })
}

// ---------- credentials ----------

fn cred_view(c: &Credential) -> CredentialView {
    CredentialView {
        id: c.id.clone(),
        name: c.name.clone(),
        username: c.username.clone(),
        has_password: c.secret.is_some(),
        created: c.created,
    }
}

#[tauri::command]
pub fn credential_list(vault: State<'_, Arc<Vault>>) -> AppResult<Vec<CredentialView>> {
    vault.read(|d| d.credentials.iter().map(cred_view).collect())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CredentialInput {
    pub id: Option<String>,
    pub name: String,
    pub username: String,
    /// `None` keeps the existing password.
    pub password: Option<String>,
}

#[tauri::command]
pub fn credential_save(vault: State<'_, Arc<Vault>>, input: CredentialInput) -> AppResult<CredentialView> {
    let input_pw = input.password.map(zeroize::Zeroizing::new);
    vault.write(|d, s| {
        let id = input.id.filter(|i| !i.is_empty()).unwrap_or_else(new_id);
        let name = if input.name.trim().is_empty() {
            input.username.clone()
        } else {
            input.name.trim().to_string()
        };
        let secret = match &input_pw {
            Some(pw) if !pw.is_empty() => Some(s.seal(pw, &format!("credential:{id}"))?),
            Some(_) => None,
            None => d.credentials.iter().find(|c| c.id == id).and_then(|c| c.secret.clone()),
        };
        let cred = Credential {
            id: id.clone(),
            name,
            username: input.username.trim().to_string(),
            secret,
            created: d.credentials.iter().find(|c| c.id == id).map(|c| c.created).unwrap_or_else(now),
        };
        d.credentials.retain(|c| c.id != id);
        d.credentials.push(cred.clone());
        Ok(cred_view(&cred))
    })
}

#[tauri::command]
pub fn credential_delete(vault: State<'_, Arc<Vault>>, id: String) -> AppResult<()> {
    vault.write(|d, _| {
        d.credentials.retain(|c| c.id != id);
        for h in d.hosts.iter_mut().filter(|h| h.credential_id.as_deref() == Some(&id)) {
            h.credential_id = None;
        }
        Ok(())
    })
}

// ---------- keys ----------

#[tauri::command]
pub fn key_list(vault: State<'_, Arc<Vault>>) -> AppResult<Vec<KeyView>> {
    vault.read(|d| d.keys.iter().map(keys::view).collect())
}

#[tauri::command]
pub async fn key_generate(app: AppHandle, name: String, kind: String, comment: String, require_pin: Option<bool>) -> AppResult<KeyView> {
    blocking(move || {
        let vault = app.state::<Arc<Vault>>();
        vault.read(|_| ())?;
        let key = match kind.as_str() {
            "sk-ecdsa" => crate::sk::create(crate::sk::SkKind::Ecdsa, require_pin.unwrap_or(false), &comment)?,
            "sk-ed25519" => crate::sk::create(crate::sk::SkKind::Ed25519, require_pin.unwrap_or(false), &comment)?,
            _ => keys::generate(&kind, &comment)?,
        };
        let source = if kind.starts_with("sk-") { "security key" } else { "generated" };
        let name = if name.trim().is_empty() { format!("{kind} key") } else { name.trim().to_string() };
        vault.write(|d, s| {
            let entry = keys::to_entry(&key, &name, source, |pem, aad| s.seal(pem, aad))?;
            let v = keys::view(&entry);
            d.keys.push(entry);
            Ok(v)
        })
    })
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyImport {
    pub name: String,
    pub text: Option<String>,
    pub path: Option<String>,
    pub passphrase: Option<String>,
}

#[tauri::command]
pub async fn key_import(app: AppHandle, input: KeyImport) -> AppResult<KeyView> {
    blocking(move || {
        let vault = app.state::<Arc<Vault>>();
        vault.read(|_| ())?;
        let (text, default_name) = match (&input.text, &input.path) {
            (Some(t), _) if !t.trim().is_empty() => (zeroize::Zeroizing::new(t.clone()), "Imported key".to_string()),
            (_, Some(p)) => {
                let path = PathBuf::from(p);
                let meta = std::fs::metadata(&path)?;
                if meta.len() > 64 * 1024 {
                    return Err(AppError::Invalid("That file is too large to be an SSH key.".into()));
                }
                let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
                (zeroize::Zeroizing::new(std::fs::read_to_string(&path)?), name)
            }
            _ => return Err(AppError::Invalid("Paste a private key or choose a file.".into())),
        };
        let key = keys::decode(text.trim(), input.passphrase.as_deref())?;
        let fp = key.public_key().fingerprint(russh::keys::HashAlg::Sha256).to_string();
        let name = if input.name.trim().is_empty() { default_name } else { input.name.trim().to_string() };
        vault.write(|d, s| {
            if let Some(existing) = d.keys.iter().find(|k| k.fingerprint == fp) {
                return Err(AppError::Invalid(format!("This key is already in the vault as \"{}\".", existing.name)));
            }
            let entry = keys::to_entry(&key, &name, "imported", |pem, aad| s.seal(pem, aad))?;
            let v = keys::view(&entry);
            d.keys.push(entry);
            Ok(v)
        })
    })
    .await
}

#[tauri::command]
pub fn key_scan() -> Vec<keys::FoundKey> {
    keys::scan_ssh_dir()
}

#[tauri::command]
pub fn key_rename(vault: State<'_, Arc<Vault>>, id: String, name: String) -> AppResult<()> {
    vault.write(|d, _| {
        let k = d.keys.iter_mut().find(|k| k.id == id).ok_or(AppError::NotFound("That key"))?;
        k.name = name.trim().to_string();
        Ok(())
    })
}

#[tauri::command]
pub fn key_delete(vault: State<'_, Arc<Vault>>, id: String) -> AppResult<()> {
    vault.write(|d, _| {
        d.keys.retain(|k| k.id != id);
        for h in d.hosts.iter_mut().filter(|h| h.key_id.as_deref() == Some(&id)) {
            h.key_id = None;
        }
        Ok(())
    })
}

#[tauri::command]
pub async fn key_export_private(
    app: AppHandle,
    id: String,
    path: String,
    passphrase: Option<String>,
    master_password: String,
) -> AppResult<()> {
    blocking(move || {
        let vault = app.state::<Arc<Vault>>();
        // A private key leaving the vault always needs the master password, even while unlocked.
        let master_password = zeroize::Zeroizing::new(master_password);
        vault.verify_password(&master_password)?;
        let pem = vault.key_pem(&id)?.ok_or(AppError::NotFound("That key"))?;
        keys::export_private(&pem, &PathBuf::from(path), passphrase.as_deref())
    })
    .await
}

#[tauri::command]
pub fn key_export_public(vault: State<'_, Arc<Vault>>, id: String, path: String) -> AppResult<()> {
    let public = vault
        .read(|d| d.keys.iter().find(|k| k.id == id).map(|k| k.public_key.clone()))?
        .ok_or(AppError::NotFound("That key"))?;
    std::fs::write(path, format!("{public}\n"))?;
    Ok(())
}

// ---------- known hosts ----------

#[tauri::command]
pub fn known_host_list(vault: State<'_, Arc<Vault>>) -> AppResult<Vec<KnownHost>> {
    vault.read(|d| d.known_hosts.clone())
}

#[tauri::command]
pub fn known_host_delete(vault: State<'_, Arc<Vault>>, host: String, port: u16, algorithm: String) -> AppResult<()> {
    vault.write(|d, _| {
        d.known_hosts
            .retain(|k| !(k.host == host && k.port == port && k.algorithm == algorithm));
        Ok(())
    })
}

// ---------- history ----------

#[tauri::command]
pub fn history_get(vault: State<'_, Arc<Vault>>, host_key: String) -> AppResult<Vec<String>> {
    vault.read(|d| d.history.get(&host_key).cloned().unwrap_or_default())
}

#[tauri::command]
pub fn history_add(vault: State<'_, Arc<Vault>>, host_key: String, command: String) -> AppResult<()> {
    vault.add_history(&host_key, &command)
}

#[tauri::command]
pub fn history_clear(vault: State<'_, Arc<Vault>>, host_key: Option<String>) -> AppResult<()> {
    vault.write(|d, _| {
        match host_key {
            Some(k) => {
                d.history.remove(&k);
            }
            None => d.history.clear(),
        }
        Ok(())
    })
}

// ---------- settings (not secret, so the lock screen can be themed) ----------

fn settings_path(app: &AppHandle) -> AppResult<PathBuf> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| AppError::Invalid(e.to_string()))?;
    Ok(dir.join("settings.json"))
}

#[tauri::command]
pub fn settings_load(app: AppHandle) -> AppResult<Option<String>> {
    let p = settings_path(&app)?;
    if !p.exists() {
        return Ok(None);
    }
    Ok(Some(std::fs::read_to_string(p)?))
}

#[tauri::command]
pub fn settings_save(app: AppHandle, json: String) -> AppResult<()> {
    serde_json::from_str::<serde_json::Value>(&json).map_err(|_| AppError::Invalid("Settings must be JSON".into()))?;
    let p = settings_path(&app)?;
    if let Some(d) = p.parent() {
        std::fs::create_dir_all(d)?;
    }
    let tmp = p.with_extension("tmp");
    std::fs::write(&tmp, json)?;
    std::fs::rename(tmp, p)?;
    Ok(())
}

#[tauri::command]
pub fn read_text_file(path: String) -> AppResult<String> {
    let meta = std::fs::metadata(&path)?;
    if meta.len() > 64 * 1024 * 1024 {
        return Err(AppError::Invalid("That file is too large.".into()));
    }
    Ok(std::fs::read_to_string(path)?)
}

#[tauri::command]
pub fn write_text_file(path: String, contents: String) -> AppResult<()> {
    std::fs::write(path, contents)?;
    Ok(())
}

// ---------- ssh ----------

#[tauri::command]
pub fn ssh_connect(
    ssh: State<'_, SshManager>,
    vault: State<'_, Arc<Vault>>,
    request: ConnectRequest,
    on_data: Channel<InvokeResponseBody>,
    on_event: Channel<SessionEvent>,
) -> AppResult<String> {
    vault.read(|_| ())?;
    if request.address.trim().is_empty() {
        return Err(AppError::Invalid("Enter a host to connect to.".into()));
    }
    Ok(ssh.connect(vault.inner().clone(), request, on_data, on_event))
}

#[tauri::command]
pub fn ssh_write(ssh: State<'_, SshManager>, id: String, data: String) -> AppResult<()> {
    ssh.write(&id, data.into_bytes())
}

#[tauri::command]
pub fn ssh_resize(ssh: State<'_, SshManager>, id: String, cols: u32, rows: u32) -> AppResult<()> {
    ssh.resize(&id, cols, rows)
}

#[tauri::command]
pub fn ssh_close(ssh: State<'_, SshManager>, id: String) -> AppResult<()> {
    ssh.close(&id)
}

#[tauri::command]
pub fn ssh_respond(ssh: State<'_, SshManager>, id: String, reply: PromptReply) -> AppResult<()> {
    ssh.respond(&id, reply)
}

#[tauri::command]
pub async fn ssh_exec(app: AppHandle, id: String, command: String) -> AppResult<ExecResult> {
    app.state::<SshManager>().exec(&id, &command).await
}

// ---------- sftp ----------

use crate::sftp::{Entry as SftpEntry, ListEvent, ListResult, TransferEvent};

#[tauri::command]
pub async fn sftp_home(app: AppHandle, id: String) -> AppResult<String> {
    Ok(app.state::<SshManager>().sftp(&id).await?.home.clone())
}

#[tauri::command]
pub async fn sftp_resolve(app: AppHandle, id: String, path: String) -> AppResult<String> {
    app.state::<SshManager>().sftp(&id).await?.resolve(&path).await
}

#[tauri::command]
pub async fn sftp_list(app: AppHandle, id: String, path: String, token: String, on_event: Channel<ListEvent>) -> AppResult<ListResult> {
    let sftp = app.state::<SshManager>().sftp(&id).await?;
    sftp.list(&path, &token, &on_event).await
}

#[tauri::command]
pub async fn sftp_cancel(app: AppHandle, id: String, token: String) -> AppResult<()> {
    app.state::<SshManager>().sftp(&id).await?.cancel(&token);
    Ok(())
}

#[tauri::command]
pub async fn sftp_stat(app: AppHandle, id: String, path: String) -> AppResult<SftpEntry> {
    app.state::<SshManager>().sftp(&id).await?.stat(&path).await
}

#[tauri::command]
pub async fn sftp_mkdir(app: AppHandle, id: String, path: String) -> AppResult<()> {
    app.state::<SshManager>().sftp(&id).await?.mkdir(&path).await
}

#[tauri::command]
pub async fn sftp_touch(app: AppHandle, id: String, path: String) -> AppResult<()> {
    app.state::<SshManager>().sftp(&id).await?.touch(&path).await
}

#[tauri::command]
pub async fn sftp_rename(app: AppHandle, id: String, from: String, to: String) -> AppResult<()> {
    app.state::<SshManager>().sftp(&id).await?.rename(&from, &to).await
}

#[tauri::command]
pub async fn sftp_chmod(app: AppHandle, id: String, path: String, mode: u32) -> AppResult<()> {
    app.state::<SshManager>().sftp(&id).await?.chmod(&path, mode).await
}

#[tauri::command]
pub async fn sftp_delete(app: AppHandle, id: String, paths: Vec<String>, token: String) -> AppResult<u32> {
    app.state::<SshManager>().sftp(&id).await?.delete(&paths, &token).await
}

/// Starts a download and returns at once; progress arrives on `on_event`.
#[tauri::command]
pub async fn sftp_download(app: AppHandle, id: String, paths: Vec<String>, local_dir: String, token: String, on_event: Channel<TransferEvent>) -> AppResult<()> {
    let sftp = app.state::<SshManager>().sftp(&id).await?;
    tauri::async_runtime::spawn(async move {
        sftp.download(&paths, &PathBuf::from(local_dir), &token, &on_event).await;
    });
    Ok(())
}

/// Starts an upload and returns at once; progress arrives on `on_event`.
#[tauri::command]
pub async fn sftp_upload(app: AppHandle, id: String, paths: Vec<String>, remote_dir: String, token: String, on_event: Channel<TransferEvent>) -> AppResult<()> {
    let sftp = app.state::<SshManager>().sftp(&id).await?;
    let locals: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
    tauri::async_runtime::spawn(async move {
        sftp.upload(&locals, &remote_dir, &token, &on_event).await;
    });
    Ok(())
}

#[tauri::command]
pub async fn sftp_read_text(app: AppHandle, id: String, path: String) -> AppResult<String> {
    app.state::<SshManager>().sftp(&id).await?.read_text(&path, 8 * 1024 * 1024).await
}

#[tauri::command]
pub async fn sftp_write_text(app: AppHandle, id: String, path: String, content: String) -> AppResult<()> {
    app.state::<SshManager>().sftp(&id).await?.write_text(&path, &content).await
}

// ---------- port forwarding ----------

#[tauri::command]
pub async fn forward_start(app: AppHandle, id: String, spec: crate::vault::ForwardSpec) -> AppResult<()> {
    app.state::<SshManager>().forward_start(&id, spec).await
}

#[tauri::command]
pub async fn forward_stop(app: AppHandle, id: String, forward_id: String, remove: bool) -> AppResult<()> {
    app.state::<SshManager>().forward_stop(&id, &forward_id, remove).await
}

#[tauri::command]
pub fn forward_list(ssh: State<'_, SshManager>, id: String) -> AppResult<()> {
    ssh.forward_list(&id)
}

// ---------- ~/.ssh/config ----------

#[tauri::command]
pub fn ssh_config_scan() -> Vec<crate::ssh_config::ConfigHost> {
    crate::ssh_config::scan()
}

// ---------- snippets (in the vault: they may hold secrets) ----------

#[tauri::command]
pub fn snippet_list(vault: State<'_, Arc<Vault>>) -> AppResult<Vec<crate::vault::Snippet>> {
    vault.read(|d| d.snippets.clone())
}

#[tauri::command]
pub fn snippet_save(vault: State<'_, Arc<Vault>>, mut snippet: crate::vault::Snippet) -> AppResult<crate::vault::Snippet> {
    if snippet.command.is_empty() {
        return Err(AppError::Invalid("A snippet needs a command.".into()));
    }
    vault.write(|d, _| {
        if snippet.id.is_empty() {
            snippet.id = new_id();
        }
        if snippet.name.trim().is_empty() {
            snippet.name = snippet.command.lines().next().unwrap_or("").chars().take(40).collect();
        }
        match d.snippets.iter_mut().find(|s| s.id == snippet.id) {
            Some(s) => *s = snippet.clone(),
            None => d.snippets.push(snippet.clone()),
        }
        Ok(snippet)
    })
}

#[tauri::command]
pub fn snippet_delete(vault: State<'_, Arc<Vault>>, id: String) -> AppResult<()> {
    vault.write(|d, _| {
        d.snippets.retain(|s| s.id != id);
        Ok(())
    })
}

// ---------- local shells ----------

#[tauri::command]
pub fn local_shells() -> Vec<crate::pty::ShellInfo> {
    crate::pty::detect()
}

#[tauri::command]
pub fn pty_spawn(
    pty: State<'_, crate::pty::PtyManager>,
    shell: String,
    cols: u16,
    rows: u16,
    on_data: Channel<InvokeResponseBody>,
    on_event: Channel<crate::pty::PtyEvent>,
) -> AppResult<String> {
    pty.spawn(&shell, cols, rows, on_data, on_event)
}

#[tauri::command]
pub fn pty_write(pty: State<'_, crate::pty::PtyManager>, id: String, data: String) -> AppResult<()> {
    pty.write(&id, data.as_bytes())
}

#[tauri::command]
pub fn pty_resize(pty: State<'_, crate::pty::PtyManager>, id: String, cols: u16, rows: u16) -> AppResult<()> {
    pty.resize(&id, cols, rows)
}

#[tauri::command]
pub fn pty_close(pty: State<'_, crate::pty::PtyManager>, id: String) {
    pty.close(&id)
}

// ---------- logging, reachability, backup, workspace ----------

/// Append text to a session log file.
#[tauri::command]
pub fn log_append(path: String, text: String) -> AppResult<()> {
    use std::io::Write;
    let mut f = std::fs::OpenOptions::new().create(true).append(true).open(path)?;
    f.write_all(text.as_bytes())?;
    Ok(())
}

/// TCP connect time to a host's SSH port, in milliseconds; None if unreachable.
#[tauri::command]
pub async fn host_ping(address: String, port: u16) -> Option<u32> {
    let start = std::time::Instant::now();
    let fut = crate::ssh::connect_tcp(&address, port);
    match tokio::time::timeout(std::time::Duration::from_secs(3), fut).await {
        Ok(Ok(_)) => Some(start.elapsed().as_millis().max(1) as u32),
        _ => None,
    }
}

#[tauri::command]
pub fn vault_backup(vault: State<'_, Arc<Vault>>, path: String) -> AppResult<()> {
    vault.backup(std::path::Path::new(&path))
}

#[tauri::command]
pub async fn vault_restore(app: AppHandle, path: String, password: String) -> AppResult<()> {
    blocking(move || app.state::<Arc<Vault>>().restore(std::path::Path::new(&path), &password)).await
}

#[tauri::command]
pub fn workspace_save(vault: State<'_, Arc<Vault>>, json: String) -> AppResult<()> {
    vault.write(|d, _| {
        d.workspace = Some(json);
        Ok(())
    })
}

#[tauri::command]
pub fn workspace_load(vault: State<'_, Arc<Vault>>) -> AppResult<Option<String>> {
    vault.read(|d| d.workspace.clone())
}

// ---------- AI assistant ----------

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProviderView {
    #[serde(flatten)]
    pub settings: crate::ai::ProviderSettings,
    pub has_key: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProviderInput {
    pub id: Option<String>,
    pub name: String,
    pub kind: String,
    pub base_url: String,
    pub model: String,
    pub effort: Option<String>,
    /// None keeps the saved key; Some("") removes it.
    pub api_key: Option<String>,
}

fn ai_view(p: &crate::vault::AiProvider) -> AiProviderView {
    AiProviderView { settings: p.settings.clone(), has_key: p.secret.is_some() }
}

fn ai_key(vault: &Vault, id: &str) -> AppResult<(crate::ai::ProviderSettings, Option<zeroize::Zeroizing<String>>)> {
    let p = vault
        .read(|d| d.ai_providers.iter().find(|p| p.settings.id == id).cloned())?
        .ok_or(AppError::NotFound("That AI provider"))?;
    let key = match &p.secret {
        Some(s) => Some(vault.unseal(s, &format!("ai:{id}"))?),
        None => None,
    };
    Ok((p.settings, key))
}

#[tauri::command]
pub fn ai_provider_list(vault: State<'_, Arc<Vault>>) -> AppResult<Vec<AiProviderView>> {
    vault.read(|d| d.ai_providers.iter().map(ai_view).collect())
}

#[tauri::command]
pub fn ai_provider_save(vault: State<'_, Arc<Vault>>, input: AiProviderInput) -> AppResult<AiProviderView> {
    if !["anthropic", "openai", "azure", "gemini", "compatible"].contains(&input.kind.as_str()) {
        return Err(AppError::Invalid("Unknown provider type.".into()));
    }
    let base = input.base_url.trim();
    if !(base.starts_with("https://") || base.starts_with("http://")) {
        return Err(AppError::Invalid("The base URL must start with https:// or http://".into()));
    }
    let key = input.api_key.map(zeroize::Zeroizing::new);
    vault.write(|d, s| {
        let id = input.id.filter(|i| !i.is_empty()).unwrap_or_else(new_id);
        let existing = d.ai_providers.iter().find(|p| p.settings.id == id).and_then(|p| p.secret.clone());
        let secret = match &key {
            None => existing,
            Some(k) if k.trim().is_empty() => None,
            Some(k) => Some(s.seal(k.trim(), &format!("ai:{id}"))?),
        };
        let p = crate::vault::AiProvider {
            settings: crate::ai::ProviderSettings {
                id: id.clone(),
                name: if input.name.trim().is_empty() { input.kind.clone() } else { input.name.trim().to_string() },
                kind: input.kind,
                base_url: base.trim_end_matches('/').to_string(),
                model: input.model.trim().to_string(),
                effort: input.effort.filter(|e| !e.is_empty()),
            },
            secret,
        };
        let v = ai_view(&p);
        match d.ai_providers.iter_mut().find(|x| x.settings.id == id) {
            Some(x) => *x = p,
            None => d.ai_providers.push(p),
        }
        Ok(v)
    })
}

#[tauri::command]
pub fn ai_provider_delete(vault: State<'_, Arc<Vault>>, id: String) -> AppResult<()> {
    vault.write(|d, _| {
        d.ai_providers.retain(|p| p.settings.id != id);
        Ok(())
    })
}

/// List a provider's models, with a key typed in the form or the saved one.
#[tauri::command]
pub async fn ai_models(app: AppHandle, kind: String, base_url: String, api_key: Option<String>, provider_id: Option<String>) -> AppResult<crate::ai::ModelList> {
    let vault = app.state::<Arc<Vault>>().inner().clone();
    let (kind, base_url, key) = match api_key.filter(|k| !k.trim().is_empty()) {
        Some(k) => (kind, base_url, Some(zeroize::Zeroizing::new(k.trim().to_string()))),
        // A saved key only ever goes to the address it was saved with.
        None => match provider_id.and_then(|id| ai_key(&vault, &id).ok()) {
            Some((saved, k)) => (saved.kind, saved.base_url, k),
            None => (kind, base_url, None),
        },
    };
    app.state::<crate::ai::AiManager>().list_models(&kind, &base_url, key.as_deref().map(|k| k.as_str())).await
}

#[tauri::command]
pub async fn ai_complete(
    app: AppHandle,
    provider_id: String,
    system: String,
    messages: Vec<crate::ai::ChatMessage>,
    max_tokens: u32,
    token: String,
    on_event: Channel<crate::ai::AiEvent>,
) -> AppResult<String> {
    let vault = app.state::<Arc<Vault>>().inner().clone();
    let (settings, key) = ai_key(&vault, &provider_id)?;
    app.state::<crate::ai::AiManager>()
        .complete(&settings, key, &system, &messages, max_tokens.clamp(64, 32_000), &token, &on_event)
        .await
}

#[tauri::command]
pub fn ai_cancel(ai: State<'_, crate::ai::AiManager>, token: String) {
    ai.cancel(&token)
}

// ---------- passkeys ----------

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PasskeyStatus {
    pub supported: bool,
    pub enrolled: usize,
}

fn window_handle(app: &AppHandle) -> AppResult<isize> {
    #[cfg(windows)]
    {
        let w = app.get_webview_window("main").ok_or(AppError::NotFound("The main window"))?;
        let h = w.hwnd().map_err(|e| AppError::Invalid(e.to_string()))?;
        Ok(h.0 as isize)
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        Ok(0)
    }
}

#[tauri::command]
pub fn passkey_status(vault: State<'_, Arc<Vault>>) -> PasskeyStatus {
    PasskeyStatus {
        supported: crate::passkey::supported(),
        enrolled: vault.passkey_wraps().map(|w| w.len()).unwrap_or(0),
    }
}

#[tauri::command]
pub fn passkey_list(vault: State<'_, Arc<Vault>>) -> AppResult<Vec<crate::vault::PasskeyView>> {
    vault.list_passkeys()
}

/// Create a passkey, then ask for it once to get its PRF output, and wrap the
/// data key with it. Windows shows its own dialog for each step.
#[tauri::command]
pub async fn passkey_add(app: AppHandle, name: String) -> AppResult<crate::vault::PasskeyView> {
    use base64::{engine::general_purpose::STANDARD as B64, Engine};
    let hwnd = window_handle(&app)?;
    let vault = app.state::<Arc<Vault>>().inner().clone();
    vault.read(|_| ())?;
    blocking(move || {
        let existing: Vec<Vec<u8>> = vault.passkey_wraps()?.iter().filter_map(|w| B64.decode(&w.credential_id).ok()).collect();
        let id = crate::passkey::create(hwnd, &existing)?;
        let salt: [u8; 32] = crate::crypto::random_array();
        let a = crate::passkey::assert(hwnd, &[(id.clone(), salt.to_vec())]).inspect_err(|_| crate::passkey::delete_platform(&id))?;
        vault.add_passkey(&name, &a.credential_id, crate::passkey::RP_ID, &salt, &a.prf)
    })
    .await
}

#[tauri::command]
pub async fn passkey_unlock(app: AppHandle) -> AppResult<()> {
    use base64::{engine::general_purpose::STANDARD as B64, Engine};
    let hwnd = window_handle(&app)?;
    let vault = app.state::<Arc<Vault>>().inner().clone();
    blocking(move || {
        let creds: Vec<(Vec<u8>, Vec<u8>)> = vault
            .passkey_wraps()?
            .iter()
            .filter_map(|w| Some((B64.decode(&w.credential_id).ok()?, B64.decode(&w.salt).ok()?)))
            .collect();
        let a = crate::passkey::assert(hwnd, &creds)?;
        vault.unlock_with_passkey(&a.credential_id, &a.prf)
    })
    .await
}

#[tauri::command]
pub fn passkey_remove(vault: State<'_, Arc<Vault>>, id: String) -> AppResult<()> {
    if let Some(cred) = vault.remove_passkey(&id)? {
        crate::passkey::delete_platform(&cred);
    }
    Ok(())
}

// ---------- run on many hosts ----------

#[derive(Default)]
pub struct FleetRuns {
    cancelled: std::sync::Mutex<std::collections::HashSet<String>>,
}

#[derive(serde::Serialize, Clone)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum FleetEvent {
    #[serde(rename_all = "camelCase")]
    Started { host_id: String },
    Finished { result: crate::ssh::HostRun },
    Done,
}

/// Run a command on many saved hosts, a few at a time, streaming each result.
#[tauri::command]
pub async fn fleet_run(app: AppHandle, host_ids: Vec<String>, command: String, run_id: String, timeout_secs: u64, on_event: Channel<FleetEvent>) -> AppResult<()> {
    let vault = app.state::<Arc<Vault>>().inner().clone();
    vault.read(|_| ())?;
    if command.trim().is_empty() {
        return Err(AppError::Invalid("Enter a command to run.".into()));
    }
    let limit = Arc::new(tokio::sync::Semaphore::new(8));
    let timeout = std::time::Duration::from_secs(timeout_secs.clamp(5, 3600));
    let mut tasks = tokio::task::JoinSet::new();
    for id in host_ids {
        let (vault, limit, ev, cmd, app, run) = (vault.clone(), limit.clone(), on_event.clone(), command.clone(), app.clone(), run_id.clone());
        tasks.spawn(async move {
            let _permit = limit.acquire_owned().await;
            if app.state::<FleetRuns>().cancelled.lock().unwrap().contains(&run) {
                return;
            }
            let _ = ev.send(FleetEvent::Started { host_id: id.clone() });
            let result = crate::ssh::run_on_host(vault, id, cmd, timeout).await;
            let _ = ev.send(FleetEvent::Finished { result });
        });
    }
    while tasks.join_next().await.is_some() {}
    app.state::<FleetRuns>().cancelled.lock().unwrap().remove(&run_id);
    let _ = on_event.send(FleetEvent::Done);
    Ok(())
}

/// Stop starting new hosts for a run; ones already running finish or time out.
#[tauri::command]
pub fn fleet_cancel(runs: State<'_, FleetRuns>, run_id: String) {
    runs.cancelled.lock().unwrap().insert(run_id);
}

/// Every host's history, for searching across servers.
#[tauri::command]
pub fn history_all(vault: State<'_, Arc<Vault>>) -> AppResult<Vec<(String, Vec<String>)>> {
    vault.read(|d| d.history.iter().map(|(k, v)| (k.clone(), v.clone())).collect())
}

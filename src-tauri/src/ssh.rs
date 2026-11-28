//! SSH sessions.
//!
//! Each session runs in its own task. Terminal output streams to the webview as
//! raw bytes over a Tauri channel; status changes (host key checks, password
//! prompts, forwards, close) go over a second, JSON channel. Prompts pause the
//! task until the UI answers through `respond`.
//!
//! A session can hop through jump hosts (ProxyJump): each hop's connection
//! carries the next one over a direct-tcpip channel, and every hop checks its
//! own host key and authenticates on its own.

use crate::error::{AppError, AppResult};
use crate::vault::{new_id, now, AuthMethod, Credential, ForwardSpec, KnownHost, Vault};
use russh::client::{self, AuthResult, Handle, KeyboardInteractiveAuthResponse};
use russh::keys::{HashAlg, PrivateKeyWithHashAlg, PublicKey, PublicKeyOrCertificate};
use russh::{ChannelMsg, Disconnect};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::ipc::{Channel, InvokeResponseBody};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::{mpsc, oneshot};
use zeroize::Zeroizing;

const PROMPT_TIMEOUT: Duration = Duration::from_secs(600);
const MAX_PASSWORD_TRIES: usize = 3;
const MAX_JUMPS: usize = 4;
const MAX_AGENT_KEYS: usize = 5;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectRequest {
    pub host_id: Option<String>,
    pub address: String,
    pub port: u16,
    pub username: String,
    pub cols: u32,
    pub rows: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnInfo {
    pub host: String,
    pub kex: String,
    pub cipher: String,
    pub mac: String,
    pub host_key: String,
    pub server: String,
    /// The key exchange resists quantum attacks (hybrid ML-KEM or sntrup).
    pub post_quantum: bool,
    pub compression: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ForwardStatus {
    pub spec: ForwardSpec,
    pub active: bool,
    pub error: Option<String>,
    pub connections: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SessionEvent {
    #[serde(rename_all = "camelCase")]
    Status { stage: String, message: String },
    #[serde(rename_all = "camelCase")]
    HostKey {
        host: String,
        status: String,
        algorithm: String,
        fingerprint: String,
        previous_fingerprint: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    PasswordPrompt {
        username: String,
        message: String,
        attempt: usize,
        can_save: bool,
    },
    #[serde(rename_all = "camelCase")]
    UsernamePrompt { message: String },
    Banner { text: String },
    #[serde(rename_all = "camelCase")]
    Connected { username: String, auth: String, via: Vec<String> },
    Info { info: ConnInfo },
    Forwards { list: Vec<ForwardStatus> },
    #[serde(rename_all = "camelCase")]
    Closed {
        reason: String,
        error: bool,
        exit_status: Option<u32>,
    },
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PromptReply {
    HostKey { accept: bool, save: bool },
    Password { password: Option<String>, save: bool },
    Username { username: Option<String> },
}

enum Cmd {
    Data(Vec<u8>),
    Resize(u32, u32),
    Close,
}

struct ForwardRuntime {
    spec: ForwardSpec,
    task: Option<tokio::task::JoinHandle<()>>,
    active: bool,
    error: Option<String>,
    connections: Arc<AtomicU32>,
}

type RemoteMap = Arc<Mutex<HashMap<u32, (String, u16, Arc<AtomicU32>)>>>;

struct Entry {
    tx: mpsc::UnboundedSender<Cmd>,
    handle: Mutex<Option<Arc<Handle<Client>>>>,
    /// Jump-host connections; they must stay alive for the session's lifetime.
    jumps: Mutex<Vec<Arc<Handle<Client>>>>,
    pending: Mutex<Option<oneshot::Sender<PromptReply>>>,
    sftp: tokio::sync::Mutex<Option<Arc<crate::sftp::Sftp>>>,
    forwards: Mutex<Vec<ForwardRuntime>>,
    remote_map: RemoteMap,
    events: Channel<SessionEvent>,
    /// False for background runs: any prompt (unknown host key, password) fails instead.
    interactive: bool,
}

impl Entry {
    fn new(events: Channel<SessionEvent>, interactive: bool) -> (Arc<Self>, mpsc::UnboundedReceiver<Cmd>) {
        let (tx, rx) = mpsc::unbounded_channel();
        let e = Entry {
            tx,
            handle: Mutex::new(None),
            jumps: Mutex::new(vec![]),
            pending: Mutex::new(None),
            sftp: tokio::sync::Mutex::new(None),
            forwards: Mutex::new(vec![]),
            remote_map: Arc::new(Mutex::new(HashMap::new())),
            events,
            interactive,
        };
        (Arc::new(e), rx)
    }

    /// Register a prompt and wait for the UI to answer it.
    async fn ask(&self, event: SessionEvent) -> Option<PromptReply> {
        if !self.interactive {
            return None;
        }
        let (tx, rx) = oneshot::channel();
        *self.pending.lock().unwrap() = Some(tx);
        let _ = self.events.send(event);
        tokio::time::timeout(PROMPT_TIMEOUT, rx).await.ok()?.ok()
    }

    fn status(&self, stage: &str, message: impl Into<String>) {
        let _ = self.events.send(SessionEvent::Status {
            stage: stage.into(),
            message: message.into(),
        });
    }

    fn emit_forwards(&self) {
        let list = self
            .forwards
            .lock()
            .unwrap()
            .iter()
            .map(|f| ForwardStatus {
                spec: f.spec.clone(),
                active: f.active,
                error: f.error.clone(),
                connections: f.connections.load(Ordering::Relaxed),
            })
            .collect();
        let _ = self.events.send(SessionEvent::Forwards { list });
    }
}

#[derive(Default)]
pub struct SshManager {
    sessions: Arc<Mutex<HashMap<String, Arc<Entry>>>>,
}

impl SshManager {
    fn get(&self, id: &str) -> AppResult<Arc<Entry>> {
        self.sessions
            .lock()
            .unwrap()
            .get(id)
            .cloned()
            .ok_or(AppError::NotFound("That session"))
    }

    fn handle(&self, id: &str) -> AppResult<Arc<Handle<Client>>> {
        self.get(id)?
            .handle
            .lock()
            .unwrap()
            .clone()
            .ok_or_else(|| AppError::Ssh("The session isn't connected yet.".into()))
    }

    pub fn write(&self, id: &str, data: Vec<u8>) -> AppResult<()> {
        let _ = self.get(id)?.tx.send(Cmd::Data(data));
        Ok(())
    }

    pub fn resize(&self, id: &str, cols: u32, rows: u32) -> AppResult<()> {
        let _ = self.get(id)?.tx.send(Cmd::Resize(cols, rows));
        Ok(())
    }

    pub fn close(&self, id: &str) -> AppResult<()> {
        if let Ok(e) = self.get(id) {
            e.pending.lock().unwrap().take();
            let _ = e.tx.send(Cmd::Close);
        }
        Ok(())
    }

    pub fn respond(&self, id: &str, reply: PromptReply) -> AppResult<()> {
        let e = self.get(id)?;
        let tx = e.pending.lock().unwrap().take();
        if let Some(tx) = tx {
            let _ = tx.send(reply);
        }
        Ok(())
    }

    pub fn connect(
        &self,
        vault: Arc<Vault>,
        req: ConnectRequest,
        on_data: Channel<InvokeResponseBody>,
        on_event: Channel<SessionEvent>,
    ) -> String {
        let id = new_id();
        let (entry, rx) = Entry::new(on_event.clone(), true);
        self.sessions.lock().unwrap().insert(id.clone(), entry.clone());
        let sid = id.clone();
        let sessions = self.sessions.clone();
        tauri::async_runtime::spawn(async move {
            let result = run(vault, entry.clone(), req, rx, on_data).await;
            stop_all_forwards(&entry);
            let event = match result {
                Ok(exit_status) => SessionEvent::Closed {
                    reason: "Connection closed".into(),
                    error: false,
                    exit_status,
                },
                Err(e) => SessionEvent::Closed {
                    reason: e.to_string(),
                    error: true,
                    exit_status: None,
                },
            };
            let _ = on_event.send(event);
            sessions.lock().unwrap().remove(&sid);
        });
        id
    }

    /// The session's SFTP channel, opened on first use.
    pub async fn sftp(&self, id: &str) -> AppResult<Arc<crate::sftp::Sftp>> {
        let entry = self.get(id)?;
        let mut guard = entry.sftp.lock().await;
        if let Some(s) = guard.as_ref() {
            return Ok(s.clone());
        }
        let handle = self.handle(id)?;
        let channel = handle.channel_open_session().await?;
        let sftp = tokio::time::timeout(Duration::from_secs(20), crate::sftp::Sftp::open(channel))
            .await
            .map_err(|_| AppError::Ssh("The server didn't start SFTP.".into()))?
            .map_err(|e| AppError::Ssh(format!("SFTP isn't available on this server ({e})")))?;
        let sftp = Arc::new(sftp);
        *guard = Some(sftp.clone());
        Ok(sftp)
    }

    /// Run a command on a second channel of an existing connection.
    pub async fn exec(&self, id: &str, command: &str) -> AppResult<ExecResult> {
        let handle = self.handle(id)?;
        let fut = exec_on(&handle, command, 1024 * 1024);

        tokio::time::timeout(Duration::from_secs(15), fut)
            .await
            .map_err(|_| AppError::Ssh("The command timed out.".into()))?
    }

    // ---------- port forwarding ----------

    pub async fn forward_start(&self, id: &str, mut spec: ForwardSpec) -> AppResult<()> {
        let entry = self.get(id)?;
        let handle = self.handle(id)?;
        if spec.id.is_empty() {
            spec.id = new_id();
        }
        // Replace any runtime with the same id.
        stop_forward(&entry, &spec.id);
        let result = start_forward(&entry, handle, spec.clone()).await;
        let mut list = entry.forwards.lock().unwrap();
        list.retain(|f| f.spec.id != spec.id);
        match result {
            Ok((task, connections)) => list.push(ForwardRuntime {
                spec,
                task: Some(task),
                active: true,
                error: None,
                connections,
            }),
            Err(e) => list.push(ForwardRuntime {
                spec,
                task: None,
                active: false,
                error: Some(e.to_string()),
                connections: Arc::new(AtomicU32::new(0)),
            }),
        }
        drop(list);
        entry.emit_forwards();
        Ok(())
    }

    pub async fn forward_stop(&self, id: &str, forward_id: &str, remove: bool) -> AppResult<()> {
        let entry = self.get(id)?;
        let spec = {
            let list = entry.forwards.lock().unwrap();
            list.iter().find(|f| f.spec.id == forward_id).map(|f| f.spec.clone())
        };
        stop_forward(&entry, forward_id);
        if let Some(spec) = spec {
            if spec.kind == "remote" {
                if let Ok(h) = self.handle(id) {
                    let _ = h.cancel_tcpip_forward(spec.bind_address.clone(), spec.bind_port as u32).await;
                }
                entry.remote_map.lock().unwrap().remove(&(spec.bind_port as u32));
            }
        }
        if remove {
            entry.forwards.lock().unwrap().retain(|f| f.spec.id != forward_id);
        }
        entry.emit_forwards();
        Ok(())
    }

    pub fn forward_list(&self, id: &str) -> AppResult<()> {
        self.get(id)?.emit_forwards();
        Ok(())
    }
}

fn stop_forward(entry: &Entry, forward_id: &str) {
    let mut list = entry.forwards.lock().unwrap();
    if let Some(f) = list.iter_mut().find(|f| f.spec.id == forward_id) {
        if let Some(t) = f.task.take() {
            t.abort();
        }
        f.active = false;
    }
}

fn stop_all_forwards(entry: &Entry) {
    for f in entry.forwards.lock().unwrap().iter_mut() {
        if let Some(t) = f.task.take() {
            t.abort();
        }
        f.active = false;
    }
}

async fn start_forward(
    entry: &Arc<Entry>,
    handle: Arc<Handle<Client>>,
    spec: ForwardSpec,
) -> AppResult<(tokio::task::JoinHandle<()>, Arc<AtomicU32>)> {
    let connections = Arc::new(AtomicU32::new(0));
    match spec.kind.as_str() {
        "local" | "dynamic" => {
            let listener = tokio::net::TcpListener::bind((spec.bind_address.as_str(), spec.bind_port))
                .await
                .map_err(|e| AppError::Invalid(format!("Couldn't listen on {}:{} ({e})", spec.bind_address, spec.bind_port)))?;
            let count = connections.clone();
            let task = tokio::spawn(async move {
                loop {
                    let Ok((tcp, peer)) = listener.accept().await else { continue };
                    let _ = tcp.set_nodelay(true);
                    let handle = handle.clone();
                    let spec = spec.clone();
                    let count = count.clone();
                    tokio::spawn(async move {
                        count.fetch_add(1, Ordering::Relaxed);
                        let _ = if spec.kind == "dynamic" {
                            socks5(tcp, peer, handle).await
                        } else {
                            pipe_direct(tcp, peer, handle, &spec.dest_host, spec.dest_port).await
                        };
                        count.fetch_sub(1, Ordering::Relaxed);
                    });
                }
            });
            Ok((task, connections))
        }
        "remote" => {
            let port = handle
                .tcpip_forward(spec.bind_address.clone(), spec.bind_port as u32)
                .await
                .map_err(|e| AppError::Ssh(format!("The server refused to listen on port {} ({e})", spec.bind_port)))?;
            let port = if port == 0 { spec.bind_port as u32 } else { port };
            entry
                .remote_map
                .lock()
                .unwrap()
                .insert(port, (spec.dest_host.clone(), spec.dest_port, connections.clone()));
            // Nothing to run locally: the server opens channels as connections arrive.
            Ok((tokio::spawn(std::future::pending()), connections))
        }
        other => Err(AppError::Invalid(format!("Unknown forward type: {other}"))),
    }
}

async fn pipe_direct(
    mut tcp: tokio::net::TcpStream,
    peer: std::net::SocketAddr,
    handle: Arc<Handle<Client>>,
    host: &str,
    port: u16,
) -> AppResult<()> {
    let ch = handle
        .channel_open_direct_tcpip(host, port as u32, peer.ip().to_string(), peer.port() as u32)
        .await?;
    let mut stream = ch.into_stream();
    let _ = tokio::io::copy_bidirectional(&mut tcp, &mut stream).await;
    Ok(())
}

/// A minimal SOCKS5 server (no auth, CONNECT only) that tunnels through SSH.
async fn socks5(mut tcp: tokio::net::TcpStream, peer: std::net::SocketAddr, handle: Arc<Handle<Client>>) -> AppResult<()> {
    let mut head = [0u8; 2];
    tcp.read_exact(&mut head).await?;
    if head[0] != 5 {
        return Err(AppError::Invalid("Not a SOCKS5 client".into()));
    }
    let mut methods = vec![0u8; head[1] as usize];
    tcp.read_exact(&mut methods).await?;
    if !methods.contains(&0) {
        tcp.write_all(&[5, 0xff]).await?;
        return Ok(());
    }
    tcp.write_all(&[5, 0]).await?;
    let mut req = [0u8; 4];
    tcp.read_exact(&mut req).await?;
    if req[1] != 1 {
        // Only CONNECT is supported.
        tcp.write_all(&[5, 7, 0, 1, 0, 0, 0, 0, 0, 0]).await?;
        return Ok(());
    }
    let host = match req[3] {
        1 => {
            let mut a = [0u8; 4];
            tcp.read_exact(&mut a).await?;
            std::net::Ipv4Addr::from(a).to_string()
        }
        3 => {
            let mut len = [0u8; 1];
            tcp.read_exact(&mut len).await?;
            let mut name = vec![0u8; len[0] as usize];
            tcp.read_exact(&mut name).await?;
            String::from_utf8_lossy(&name).to_string()
        }
        4 => {
            let mut a = [0u8; 16];
            tcp.read_exact(&mut a).await?;
            std::net::Ipv6Addr::from(a).to_string()
        }
        _ => return Ok(()),
    };
    let mut port = [0u8; 2];
    tcp.read_exact(&mut port).await?;
    let port = u16::from_be_bytes(port);
    match handle
        .channel_open_direct_tcpip(host, port as u32, peer.ip().to_string(), peer.port() as u32)
        .await
    {
        Ok(ch) => {
            tcp.write_all(&[5, 0, 0, 1, 0, 0, 0, 0, 0, 0]).await?;
            let mut stream = ch.into_stream();
            let _ = tokio::io::copy_bidirectional(&mut tcp, &mut stream).await;
        }
        Err(_) => {
            // Host unreachable.
            tcp.write_all(&[5, 4, 0, 1, 0, 0, 0, 0, 0, 0]).await?;
        }
    }
    Ok(())
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecResult {
    pub stdout: String,
    pub stderr: String,
    pub code: Option<u32>,
}

pub struct Client {
    vault: Arc<Vault>,
    host: String,
    port: u16,
    entry: Arc<Entry>,
}

fn fingerprint(key: &PublicKey) -> String {
    key.fingerprint(HashAlg::Sha256).to_string()
}

impl client::Handler for Client {
    type Error = AppError;

    async fn auth_banner(&mut self, banner: &str, _session: &mut client::Session) -> Result<(), Self::Error> {
        let _ = self.entry.events.send(SessionEvent::Banner { text: banner.to_string() });
        Ok(())
    }

    async fn kex_done(
        &mut self,
        _shared_secret: Option<&[u8]>,
        names: &russh::Names,
        session: &mut client::Session,
    ) -> Result<(), Self::Error> {
        let kex = names.kex.as_ref().to_string();
        let info = ConnInfo {
            host: self.host.clone(),
            post_quantum: kex.contains("mlkem") || kex.contains("sntrup"),
            kex,
            cipher: names.cipher.as_ref().to_string(),
            mac: names.client_mac.as_ref().to_string(),
            host_key: names.key.as_str().to_string(),
            server: String::from_utf8_lossy(session.remote_sshid()).trim().to_string(),
            compression: !matches!(format!("{:?}", names.client_compression).as_str(), "None"),
        };
        let _ = self.entry.events.send(SessionEvent::Info { info });
        Ok(())
    }

    async fn check_server_key(&mut self, server_key: &PublicKeyOrCertificate) -> Result<bool, Self::Error> {
        let key: PublicKey = match server_key {
            PublicKeyOrCertificate::PublicKey { key, .. } => key.clone(),
            PublicKeyOrCertificate::Certificate(cert) => PublicKey::from(cert.public_key().clone()),
        };
        let openssh = key.to_openssh().map_err(AppError::from)?;
        // Compare the key material only; the comment doesn't matter.
        let material = openssh.split_whitespace().take(2).collect::<Vec<_>>().join(" ");
        let fp = fingerprint(&key);
        let algorithm = key.algorithm().as_str().to_string();

        let vault = self.vault.clone();
        let known = vault.read(|d| {
            d.known_hosts
                .iter()
                .find(|k| k.host.eq_ignore_ascii_case(&self.host) && k.port == self.port && k.algorithm == algorithm)
                .cloned()
        })?;
        if let Some(k) = &known {
            if k.public_key == material {
                return Ok(true);
            }
        }

        let status = if known.is_some() { "changed" } else { "unknown" };
        let reply = self
            .entry
            .ask(SessionEvent::HostKey {
                host: if self.port == 22 { self.host.clone() } else { format!("{}:{}", self.host, self.port) },
                status: status.into(),
                algorithm: algorithm.clone(),
                fingerprint: fp.clone(),
                previous_fingerprint: known.as_ref().map(|k| k.fingerprint.clone()),
            })
            .await;
        match reply {
            Some(PromptReply::HostKey { accept: true, save }) => {
                if save {
                    let host = self.host.clone();
                    let port = self.port;
                    vault.write(|d, _| {
                        d.known_hosts.retain(|k| {
                            !(k.host.eq_ignore_ascii_case(&host) && k.port == port && k.algorithm == algorithm)
                        });
                        d.known_hosts.push(KnownHost {
                            host,
                            port,
                            algorithm,
                            fingerprint: fp,
                            public_key: material,
                            added: now(),
                        });
                        Ok(())
                    })?;
                }
                Ok(true)
            }
            _ if !self.entry.interactive => Err(AppError::Ssh("This host's key isn't trusted yet. Connect to it once in a terminal to check and trust it.".into())),
            _ => Err(AppError::Ssh("The host key was not trusted, so the connection was closed.".into())),
        }
    }

    async fn server_channel_open_forwarded_tcpip(
        &mut self,
        channel: russh::Channel<client::Msg>,
        connected_address: &str,
        connected_port: u32,
        _originator_address: &str,
        _originator_port: u32,
        reply: client::ChannelOpenHandle,
        _session: &mut client::Session,
    ) -> Result<(), Self::Error> {
        let target = self.entry.remote_map.lock().unwrap().get(&connected_port).cloned();
        let Some((host, port, count)) = target else {
            log_ignore(connected_address);
            return Ok(()); // dropping `reply` rejects the channel
        };
        reply.accept().await;
        tokio::spawn(async move {
            count.fetch_add(1, Ordering::Relaxed);
            if let Ok(mut tcp) = tokio::net::TcpStream::connect((host.as_str(), port)).await {
                let mut stream = channel.into_stream();
                let _ = tokio::io::copy_bidirectional(&mut tcp, &mut stream).await;
            }
            count.fetch_sub(1, Ordering::Relaxed);
        });
        Ok(())
    }
}

fn log_ignore(_addr: &str) {}

/// One connection in the chain: jump hosts first, the target last.
struct Hop {
    label: String,
    address: String,
    port: u16,
    username: String,
    auth: AuthMethod,
    key_id: Option<String>,
    password: Option<Zeroizing<String>>,
    host_id: Option<String>,
}

fn hop_for_host(vault: &Vault, host_id: &str) -> AppResult<(Hop, Option<String>, Vec<ForwardSpec>)> {
    let host = vault
        .read(|d| d.hosts.iter().find(|h| h.id == host_id).cloned())?
        .ok_or(AppError::NotFound("That host"))?;
    let mut hop = Hop {
        label: host.name.clone(),
        address: host.address.clone(),
        port: host.port,
        username: host.username.clone(),
        auth: host.auth,
        key_id: None,
        password: None,
        host_id: Some(host.id.clone()),
    };
    match host.auth {
        AuthMethod::Key => hop.key_id = host.key_id.clone(),
        AuthMethod::Password => {
            if let Some(cid) = &host.credential_id {
                if let Some((user, pw)) = vault.credential_password(cid)? {
                    if hop.username.is_empty() {
                        hop.username = user;
                    }
                    if !pw.is_empty() {
                        hop.password = Some(pw);
                    }
                }
            }
        }
        AuthMethod::Ask | AuthMethod::Agent => {}
    }
    Ok((hop, host.jump_host_id.clone(), host.forwards.clone()))
}

/// The chain of hops for a request, outermost jump host first.
fn plan(vault: &Vault, req: &ConnectRequest) -> AppResult<(Vec<Hop>, Vec<ForwardSpec>)> {
    let Some(host_id) = &req.host_id else {
        return Ok((
            vec![Hop {
                label: req.address.clone(),
                address: req.address.clone(),
                port: req.port,
                username: req.username.clone(),
                auth: AuthMethod::Ask,
                key_id: None,
                password: None,
                host_id: None,
            }],
            vec![],
        ));
    };
    let (mut target, mut jump, forwards) = hop_for_host(vault, host_id)?;
    if !req.username.is_empty() {
        target.username = req.username.clone();
    }
    let mut chain = vec![target];
    let mut seen = vec![host_id.clone()];
    while let Some(j) = jump {
        if seen.contains(&j) || seen.len() > MAX_JUMPS {
            return Err(AppError::Invalid("The jump hosts form a loop or are nested too deeply.".into()));
        }
        seen.push(j.clone());
        let (hop, next, _) = hop_for_host(vault, &j)?;
        chain.push(hop);
        jump = next;
    }
    chain.reverse();
    Ok((chain, forwards))
}

async fn try_password(handle: &mut Handle<Client>, user: &str, password: &str) -> AppResult<bool> {
    if let AuthResult::Success = handle.authenticate_password(user, password).await? {
        return Ok(true);
    }
    // Many servers only offer keyboard-interactive for passwords.
    let mut resp = handle.authenticate_keyboard_interactive_start(user, None).await?;
    for _ in 0..4 {
        match resp {
            KeyboardInteractiveAuthResponse::Success => return Ok(true),
            KeyboardInteractiveAuthResponse::Failure { .. } => return Ok(false),
            KeyboardInteractiveAuthResponse::InfoRequest { prompts, .. } => {
                let answers = prompts
                    .iter()
                    .map(|p| if p.echo { String::new() } else { password.to_string() })
                    .collect();
                resp = handle.authenticate_keyboard_interactive_respond(answers).await?;
            }
        }
    }
    Ok(false)
}

macro_rules! try_agent_with {
    ($agent:expr, $handle:expr, $user:expr) => {{
        let mut agent = $agent;
        let mut ok = false;
        if let Ok(ids) = agent.request_identities().await {
            for id in ids.into_iter().take(MAX_AGENT_KEYS) {
                let key = match id {
                    russh::keys::agent::AgentIdentity::PublicKey { key, .. } => key,
                    _ => continue,
                };
                let hash = if key.algorithm().is_rsa() {
                    $handle.best_supported_rsa_hash().await.ok().flatten().flatten()
                } else {
                    None
                };
                if let Ok(r) = $handle.authenticate_publickey_with($user, key, hash, &mut agent).await {
                    if r.success() {
                        ok = true;
                        break;
                    }
                }
            }
        }
        ok
    }};
}

/// Try the keys in the system SSH agent. Returns false if there's no agent.
async fn try_agent(handle: &mut Handle<Client>, user: &str) -> bool {
    #[cfg(windows)]
    {
        if let Ok(a) = russh::keys::agent::client::AgentClient::connect_named_pipe(r"\\.\pipe\openssh-ssh-agent").await {
            if try_agent_with!(a, handle, user) {
                return true;
            }
        }
        if let Ok(a) = russh::keys::agent::client::AgentClient::connect_pageant().await {
            if try_agent_with!(a, handle, user) {
                return true;
            }
        }
        false
    }
    #[cfg(unix)]
    {
        match russh::keys::agent::client::AgentClient::connect_env().await {
            Ok(a) => try_agent_with!(a, handle, user),
            Err(_) => false,
        }
    }
}

/// Authenticate one hop, asking the UI when needed. Returns the method used, or
/// None if the user cancelled.
async fn authenticate(handle: &mut Handle<Client>, hop: &mut Hop, entry: &Entry, vault: &Vault, is_target: bool) -> AppResult<Option<String>> {
    if hop.username.trim().is_empty() {
        let message = if is_target { "Log in as".to_string() } else { format!("Log in to {} (jump host) as", hop.label) };
        match entry.ask(SessionEvent::UsernamePrompt { message }).await {
            Some(PromptReply::Username { username: Some(u) }) if !u.trim().is_empty() => hop.username = u.trim().to_string(),
            _ => return Ok(None),
        }
    }
    let user = hop.username.clone();
    entry.status("authenticating", format!("Authenticating as {user} on {}", hop.label));

    // 1. A key from the vault.
    if let Some(key_id) = &hop.key_id {
        let pem = vault.key_pem(key_id)?.ok_or(AppError::NotFound("The host's SSH key"))?;
        let key = russh::keys::decode_secret_key(&pem, None)?;
        if let Some(sk) = crate::sk::SkKey::from_private(&key) {
            // A security key: it signs, after a touch (and its PIN, if the key needs one).
            entry.status("authenticating", "Touch your security key to sign in");
            let kind = sk.kind;
            let sk = Arc::new(sk);
            let mut signer = crate::sk::SkSigner { kind, sign: move |m: Vec<u8>| crate::sk::sign_with_device(&sk, &m) };
            match handle.authenticate_publickey_with(&user, key.public_key().clone(), None, &mut signer).await {
                Ok(r) if r.success() => return Ok(Some("security key".into())),
                Ok(_) => entry.status("authenticating", "The server didn't accept the security key."),
                Err(crate::sk::SignError::App(e)) => entry.status("authenticating", e.to_string()),
                Err(e) => return Err(AppError::Ssh(e.to_string())),
            }
        } else {
        let hash = handle.best_supported_rsa_hash().await?.flatten();
        let res = handle
            .authenticate_publickey(&user, PrivateKeyWithHashAlg::new(Arc::new(key), hash))
            .await?;
        if res.success() {
            return Ok(Some("key".into()));
        }
        entry.status("authenticating", "The server didn't accept the key.");
        }
    }
    // 2. The system SSH agent (like OpenSSH does by default).
    if matches!(hop.auth, AuthMethod::Agent | AuthMethod::Ask) {
        if try_agent(handle, &user).await {
            return Ok(Some("agent".into()));
        }
        if hop.auth == AuthMethod::Agent {
            entry.status("authenticating", "The SSH agent had no key this server accepts.");
        }
    }
    // 3. Saved password.
    if let Some(pw) = &hop.password {
        if try_password(handle, &user, pw).await? {
            return Ok(Some("password".into()));
        }
    }
    // 4. Ask.
    for attempt in 1..=MAX_PASSWORD_TRIES {
        let message = if attempt == 1 && hop.password.is_none() {
            format!("Password for {user}@{}", hop.address)
        } else {
            "That didn't work. Try the password again.".to_string()
        };
        let reply = entry
            .ask(SessionEvent::PasswordPrompt {
                username: user.clone(),
                message,
                attempt,
                can_save: hop.host_id.is_some(),
            })
            .await;
        let (password, save) = match reply {
            Some(PromptReply::Password { password: Some(p), save }) => (Zeroizing::new(p), save),
            _ => return Ok(None),
        };
        entry.status("authenticating", format!("Authenticating as {user} on {}", hop.label));
        if try_password(handle, &user, &password).await? {
            if save {
                if let Some(host_id) = &hop.host_id {
                    save_password(vault, host_id, &user, &password)?;
                }
            }
            return Ok(Some("password".into()));
        }
    }
    Err(AppError::Ssh(format!("Authentication to {} failed.", hop.label)))
}

fn ssh_config() -> Arc<client::Config> {
    Arc::new(client::Config {
        inactivity_timeout: None,
        keepalive_interval: Some(Duration::from_secs(30)),
        keepalive_max: 4,
        nodelay: true,
        ..Default::default()
    })
}

/// Connect to every address the name resolves to, each 250 ms after the last,
/// and keep the first that answers ("happy eyeballs"). Without this, a name like
/// `localhost` that resolves to an unreachable IPv6 address first waits ~20 s.
pub(crate) async fn connect_tcp(host: &str, port: u16) -> AppResult<tokio::net::TcpStream> {
    let addrs: Vec<std::net::SocketAddr> = tokio::net::lookup_host((host, port))
        .await
        .map_err(|e| AppError::Ssh(format!("Couldn't find {host}: {e}")))?
        .collect();
    if addrs.is_empty() {
        return Err(AppError::Ssh(format!("Couldn't find {host}.")));
    }
    let mut attempts = tokio::task::JoinSet::new();
    for (i, addr) in addrs.into_iter().enumerate() {
        attempts.spawn(async move {
            tokio::time::sleep(Duration::from_millis(250 * i as u64)).await;
            tokio::net::TcpStream::connect(addr).await
        });
    }
    let mut last_err = None;
    while let Some(r) = attempts.join_next().await {
        match r {
            Ok(Ok(s)) => {
                attempts.abort_all();
                let _ = s.set_nodelay(true);
                return Ok(s);
            }
            Ok(Err(e)) => last_err = Some(e),
            Err(_) => {}
        }
    }
    Err(AppError::Ssh(format!(
        "Couldn't connect to {host}:{port}: {}",
        last_err.map(|e| e.to_string()).unwrap_or_else(|| "no address answered".into())
    )))
}

/// The connected target and how we got there.
struct Connected {
    handle: Arc<Handle<Client>>,
    method: String,
    user: String,
    via: Vec<String>,
    forwards: Vec<ForwardSpec>,
}

/// Connect through any jump hosts and authenticate each hop. None if the user cancelled.
async fn connect_chain(vault: &Arc<Vault>, entry: &Arc<Entry>, req: &ConnectRequest, rx: &mut mpsc::UnboundedReceiver<Cmd>) -> AppResult<Option<Connected>> {
    let (mut hops, forwards) = plan(vault, req)?;
    let count = hops.len();
    let via: Vec<String> = hops[..count - 1].iter().map(|h| h.label.clone()).collect();

    let mut prev: Option<Arc<Handle<Client>>> = None;
    let mut method = String::new();
    let mut user = String::new();
    for (i, hop) in hops.iter_mut().enumerate() {
        let is_target = i == count - 1;
        let client = Client {
            vault: vault.clone(),
            host: hop.address.clone(),
            port: hop.port,
            entry: entry.clone(),
        };
        let connect = async {
            match &prev {
                None => {
                    entry.status("connecting", format!("Connecting to {}:{}", hop.address, hop.port));
                    let tcp = connect_tcp(&hop.address, hop.port).await?;
                    client::connect_stream(ssh_config(), tcp, client).await
                }
                Some(jump) => {
                    entry.status("connecting", format!("Connecting to {}:{} through {}", hop.address, hop.port, via[i - 1]));
                    let ch = jump
                        .channel_open_direct_tcpip(hop.address.clone(), hop.port as u32, "127.0.0.1", 0)
                        .await
                        .map_err(|e| AppError::Ssh(format!("The jump host couldn't reach {}:{} ({e})", hop.address, hop.port)))?;
                    client::connect_stream(ssh_config(), ch.into_stream(), client).await
                }
            }
        };
        let mut handle = tokio::select! {
            r = tokio::time::timeout(Duration::from_secs(20), connect) => match r {
                Ok(r) => r?,
                Err(_) => return Err(AppError::Ssh(format!("Timed out connecting to {}:{}", hop.address, hop.port))),
            },
            _ = wait_for_close(rx) => return Ok(None),
        };
        let m = tokio::select! {
            m = authenticate(&mut handle, hop, entry, vault, is_target) => m?,
            _ = wait_for_close(rx) => return Ok(None),
        };
        let Some(m) = m else { return Ok(None) };
        let handle = Arc::new(handle);
        if is_target {
            method = m;
            user = hop.username.clone();
            *entry.handle.lock().unwrap() = Some(handle.clone());
        } else {
            entry.jumps.lock().unwrap().push(handle.clone());
        }
        prev = Some(handle);
    }
    Ok(Some(Connected { handle: prev.expect("at least one hop"), method, user, via, forwards }))
}

async fn run(
    vault: Arc<Vault>,
    entry: Arc<Entry>,
    req: ConnectRequest,
    mut rx: mpsc::UnboundedReceiver<Cmd>,
    on_data: Channel<InvokeResponseBody>,
) -> AppResult<Option<u32>> {
    let Some(Connected { handle, method, user, via, forwards }) = connect_chain(&vault, &entry, &req, &mut rx).await? else {
        return Ok(None);
    };
    entry.status("opening", "Opening a shell");
    let channel = handle.channel_open_session().await?;
    channel
        .request_pty(false, "xterm-256color", req.cols.max(2), req.rows.max(2), 0, 0, &[])
        .await?;
    let _ = channel.set_env(false, "COLORTERM", "truecolor").await;
    channel.request_shell(false).await?;
    if let Some(host_id) = &req.host_id {
        let host_id = host_id.clone();
        let _ = vault.write(|d, _| {
            if let Some(h) = d.hosts.iter_mut().find(|h| h.id == host_id) {
                h.last_used = Some(now());
            }
            Ok(())
        });
    }
    let _ = entry.events.send(SessionEvent::Connected {
        username: user,
        auth: method,
        via,
    });

    // Saved port forwards.
    for spec in forwards {
        if !spec.auto_start {
            let mut list = entry.forwards.lock().unwrap();
            list.push(ForwardRuntime {
                spec,
                task: None,
                active: false,
                error: None,
                connections: Arc::new(AtomicU32::new(0)),
            });
            continue;
        }
        let res = start_forward(&entry, handle.clone(), spec.clone()).await;
        let mut list = entry.forwards.lock().unwrap();
        match res {
            Ok((task, connections)) => list.push(ForwardRuntime { spec, task: Some(task), active: true, error: None, connections }),
            Err(e) => list.push(ForwardRuntime {
                spec,
                task: None,
                active: false,
                error: Some(e.to_string()),
                connections: Arc::new(AtomicU32::new(0)),
            }),
        }
    }
    entry.emit_forwards();

    let (mut read, write) = channel.split();
    let mut exit_status = None;
    loop {
        tokio::select! {
            msg = read.wait() => match msg {
                Some(ChannelMsg::Data { data }) | Some(ChannelMsg::ExtendedData { data, .. }) => {
                    let _ = on_data.send(InvokeResponseBody::Raw(data.to_vec()));
                }
                Some(ChannelMsg::ExitStatus { exit_status: s }) => exit_status = Some(s),
                Some(ChannelMsg::Close) | None => break,
                _ => {}
            },
            cmd = rx.recv() => match cmd {
                Some(Cmd::Data(d)) => { write.data_bytes(d).await?; }
                Some(Cmd::Resize(c, r)) => { let _ = write.window_change(c, r, 0, 0).await; }
                Some(Cmd::Close) | None => { let _ = write.close().await; break; }
            },
        }
    }
    let _ = handle.disconnect(Disconnect::ByApplication, "", "en").await;
    for j in entry.jumps.lock().unwrap().drain(..).rev() {
        tokio::spawn(async move {
            let _ = j.disconnect(Disconnect::ByApplication, "", "en").await;
        });
    }
    Ok(exit_status)
}

/// Resolve when the UI closes the session before it connects.
async fn wait_for_close(rx: &mut mpsc::UnboundedReceiver<Cmd>) {
    loop {
        match rx.recv().await {
            Some(Cmd::Close) | None => return,
            _ => {}
        }
    }
}

/// Save a password the user typed as a credential and link it to the host.
fn save_password(vault: &Vault, host_id: &str, user: &str, password: &str) -> AppResult<()> {
    vault.write(|d, s| {
        let host = d.hosts.iter().find(|h| h.id == host_id).cloned();
        let Some(host) = host else { return Ok(()) };
        let existing = host
            .credential_id
            .as_ref()
            .and_then(|cid| d.credentials.iter().position(|c| &c.id == cid));
        let cred_id = match existing {
            Some(i) => {
                let c = &mut d.credentials[i];
                c.username = user.to_string();
                c.secret = Some(s.seal(password, &format!("credential:{}", c.id))?);
                c.id.clone()
            }
            None => {
                let id = new_id();
                d.credentials.push(Credential {
                    secret: Some(s.seal(password, &format!("credential:{id}"))?),
                    id: id.clone(),
                    name: format!("{user}@{}", host.name),
                    username: user.to_string(),
                    created: now(),
                });
                id
            }
        };
        if let Some(h) = d.hosts.iter_mut().find(|h| h.id == host_id) {
            h.credential_id = Some(cred_id);
            if h.auth == AuthMethod::Ask {
                h.auth = AuthMethod::Password;
            }
            if h.username.is_empty() {
                h.username = user.to_string();
            }
        }
        Ok(())
    })
}

/// End-to-end test against a real OpenSSH server. Run with tests/e2e/run.ps1,
/// which starts a throwaway container and sets NOTLEY_E2E_PORT.
#[cfg(test)]
mod e2e {
    use super::*;
    use crate::sftp::ListEvent;
    use crate::vault::{Credential, Host};
    use serde_json::Value;
    use std::sync::Mutex as StdMutex;
    use std::time::Instant;

    type Events = Arc<StdMutex<Vec<Value>>>;
    type Data = Arc<StdMutex<Vec<u8>>>;

    fn channels() -> (Channel<InvokeResponseBody>, Channel<SessionEvent>, Data, Events) {
        let data: Data = Default::default();
        let events: Events = Default::default();
        let d = data.clone();
        let e = events.clone();
        let data_ch = Channel::new(move |body| {
            if let InvokeResponseBody::Raw(b) = body {
                d.lock().unwrap().extend(b);
            }
            Ok(())
        });
        let ev_ch = Channel::new(move |body| {
            if let InvokeResponseBody::Json(s) = body {
                e.lock().unwrap().push(serde_json::from_str(&s).unwrap());
            }
            Ok(())
        });
        (data_ch, ev_ch, data, events)
    }

    /// Wait for an event matching `pred`, trusting host keys along the way.
    async fn until(mgr: &SshManager, id: &str, events: &Events, pred: impl Fn(&Value) -> bool) -> Value {
        let start = Instant::now();
        let mut seen = 0;
        loop {
            let list = events.lock().unwrap().clone();
            for ev in &list[seen..] {
                println!("event: {ev}");
                match ev["type"].as_str() {
                    Some("hostKey") => mgr.respond(id, PromptReply::HostKey { accept: true, save: true }).unwrap(),
                    Some("passwordPrompt") | Some("usernamePrompt") => panic!("unexpected prompt: {ev}"),
                    Some("closed") if !pred(ev) => panic!("session closed: {ev}"),
                    _ => {}
                }
                if pred(ev) {
                    return ev.clone();
                }
            }
            seen = list.len();
            assert!(start.elapsed() < Duration::from_secs(40), "timed out waiting for an event");
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }

    async fn output_contains(data: &Data, needle: &str) {
        let start = Instant::now();
        while !String::from_utf8_lossy(&data.lock().unwrap()).contains(needle) {
            assert!(start.elapsed() < Duration::from_secs(15), "terminal never printed {needle:?}");
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }

    fn free_port() -> u16 {
        std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port()
    }

    async fn read_banner(tcp: &mut tokio::net::TcpStream) -> String {
        let mut buf = vec![0u8; 64];
        let n = tokio::time::timeout(Duration::from_secs(10), tcp.read(&mut buf)).await.unwrap().unwrap();
        String::from_utf8_lossy(&buf[..n]).to_string()
    }

    fn host(id: &str, name: &str, address: &str, port: u16, jump: Option<&str>, forwards: Vec<ForwardSpec>) -> Host {
        Host {
            id: id.into(),
            name: name.into(),
            group: String::new(),
            address: address.into(),
            port,
            username: "tester".into(),
            auth: AuthMethod::Password,
            credential_id: Some("c1".into()),
            key_id: None,
            color: None,
            notes: String::new(),
            created: 0,
            last_used: None,
            jump_host_id: jump.map(Into::into),
            forwards,
            startup: String::new(),
            production: false,
            tmux: false,
        }
    }

    fn fwd(kind: &str, bind_port: u16, dest_port: u16) -> ForwardSpec {
        ForwardSpec {
            id: new_id(),
            kind: kind.into(),
            bind_address: "127.0.0.1".into(),
            bind_port,
            dest_host: if kind == "dynamic" { String::new() } else { "127.0.0.1".into() },
            dest_port,
            auto_start: true,
            label: String::new(),
        }
    }

    struct Trusting;
    impl russh::client::Handler for Trusting {
        type Error = russh::Error;
        async fn check_server_key(&mut self, _key: &PublicKeyOrCertificate) -> Result<bool, Self::Error> {
            Ok(true)
        }
    }

    async fn raw_connect(port: u16) -> russh::client::Handle<Trusting> {
        let config = Arc::new(russh::client::Config::default());
        russh::client::connect(config, ("127.0.0.1", port), Trusting).await.unwrap()
    }

    async fn raw_exec(h: &russh::client::Handle<Trusting>, cmd: &str) -> u32 {
        let mut ch = h.channel_open_session().await.unwrap();
        ch.exec(true, cmd).await.unwrap();
        while let Some(msg) = ch.wait().await {
            if let russh::ChannelMsg::ExitStatus { exit_status } = msg {
                return exit_status;
            }
        }
        panic!("no exit status for {cmd}");
    }

    /// Security-key sign-in against a real OpenSSH server. A software P-256 key stands
    /// in for the YubiKey; everything after the device (signature format, flags,
    /// counter, russh's signer path) is the code real keys use.
    #[tokio::test(flavor = "multi_thread")]
    #[ignore]
    async fn e2e_security_key() {
        use crate::sk::tests::SoftKey;
        use crate::sk::{SkKind, SkSigner};
        let Ok(port) = std::env::var("NOTLEY_E2E_PORT") else {
            println!("NOTLEY_E2E_PORT not set; skipping");
            return;
        };
        let port: u16 = port.parse().unwrap();
        let soft = Arc::new(SoftKey::new());
        let public = soft.public_key();
        let line = public.to_openssh().unwrap();
        assert!(line.starts_with("sk-ecdsa-sha2-nistp256@openssh.com "), "{line}");

        // Install the public key using the password.
        let mut h = raw_connect(port).await;
        assert!(h.authenticate_password("tester", "tester-pass").await.unwrap().success());
        assert_eq!(raw_exec(&h, &format!("mkdir -p ~/.ssh && chmod 700 ~/.ssh && echo '{line}' >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys")).await, 0);

        // Sign in with it.
        let mut h = raw_connect(port).await;
        let k = soft.clone();
        let mut signer = SkSigner { kind: SkKind::Ecdsa, sign: move |m: Vec<u8>| Ok(k.assert(&m, 1)) };
        let r = h.authenticate_publickey_with("tester", public.clone(), None, &mut signer).await.unwrap();
        assert!(r.success(), "sshd rejected the security-key signature");
        assert_eq!(raw_exec(&h, "true").await, 0);
        println!("security-key sign-in accepted");

        // The server really checks: a signature from a different key is refused.
        let mut h = raw_connect(port).await;
        let impostor = Arc::new(SoftKey::new());
        let mut signer = SkSigner { kind: SkKind::Ecdsa, sign: move |m: Vec<u8>| Ok(impostor.assert(&m, 2)) };
        let r = h.authenticate_publickey_with("tester", public, None, &mut signer).await.unwrap();
        assert!(!r.success(), "sshd accepted a signature from the wrong key");
        println!("wrong-key signature refused");
    }

    #[tokio::test(flavor = "multi_thread")]
    #[ignore]
    async fn e2e() {
        let Ok(port) = std::env::var("NOTLEY_E2E_PORT") else {
            println!("NOTLEY_E2E_PORT not set; skipping");
            return;
        };
        let port: u16 = port.parse().unwrap();
        let path = std::env::temp_dir().join(format!("notley-e2e-{}.ntv", new_id()));
        let vault = Arc::new(Vault::new(path.clone()));
        vault.create("e2e master password").unwrap();
        let (local_port, socks_port) = (free_port(), free_port());
        vault
            .write(|d, s| {
                d.credentials.push(Credential {
                    id: "c1".into(),
                    name: "tester".into(),
                    username: "tester".into(),
                    secret: Some(s.seal("tester-pass", "credential:c1")?),
                    created: 0,
                });
                d.hosts.push(host("h1", "box", "127.0.0.1", port, None, vec![fwd("local", local_port, 22), fwd("dynamic", socks_port, 0)]));
                // Reached through h1: the container's own sshd on its port 22.
                d.hosts.push(host("h2", "inner", "localhost", 22, Some("h1"), vec![]));
                Ok(())
            })
            .unwrap();
        let mgr = SshManager::default();
        let req = |id: &str| ConnectRequest { host_id: Some(id.into()), address: String::new(), port: 0, username: String::new(), cols: 100, rows: 30 };

        // 1. Connect with a saved password, trusting the new host key.
        let (data_ch, ev_ch, data, events) = channels();
        let id = mgr.connect(vault.clone(), req("h1"), data_ch, ev_ch);
        until(&mgr, &id, &events, |e| e["type"] == "connected").await;
        let info = events.lock().unwrap().iter().find(|e| e["type"] == "info").cloned().expect("connection info");
        println!("negotiated: {}", info["info"]);
        assert!(info["info"]["postQuantum"].as_bool().unwrap(), "expected a post-quantum key exchange from OpenSSH 10");
        assert_eq!(vault.read(|d| d.known_hosts.len()).unwrap(), 1, "host key saved");

        // 2. The shell runs commands.
        mgr.write(&id, b"echo e2e-$((40+2))\n".to_vec()).unwrap();
        output_contains(&data, "e2e-42").await;

        // 3. Exec on a second channel.
        let r = mgr.exec(&id, "uname -s").await.unwrap();
        assert_eq!(r.stdout.trim(), "Linux");

        // 3b. Background runs: no terminal, no prompts.
        let ok = run_on_host(vault.clone(), "h1".into(), "echo fleet-$((40+2)); exit 3".into(), Duration::from_secs(20)).await;
        assert_eq!(ok.error, None);
        assert_eq!(ok.stdout.trim(), "fleet-42");
        assert_eq!(ok.code, Some(3));
        // `localhost` resolves to IPv6 first here, which Docker doesn't publish on: still fast.
        let t = std::time::Instant::now();
        let mut tcp = connect_tcp("localhost", port).await.unwrap();
        assert!(read_banner(&mut tcp).await.starts_with("SSH-2.0-OpenSSH"));
        assert!(t.elapsed() < Duration::from_secs(3), "happy eyeballs took {:?}", t.elapsed());

        // With the host key forgotten, a background run refuses instead of prompting.
        let saved_keys = vault.read(|d| d.known_hosts.clone()).unwrap();
        vault.write(|d, _| Ok(d.known_hosts.clear())).unwrap();
        let untrusted = run_on_host(vault.clone(), "h1".into(), "true".into(), Duration::from_secs(20)).await;
        assert!(untrusted.error.as_deref().unwrap_or("").contains("isn't trusted yet"), "{untrusted:?}");
        vault.write(|d, _| Ok(d.known_hosts = saved_keys)).unwrap();
        // A host with no saved password fails with a clear message instead of waiting.
        vault
            .write(|d, _| {
                let mut ask = host("h4", "asks", "127.0.0.1", port, None, vec![]);
                ask.auth = AuthMethod::Ask;
                ask.credential_id = None;
                d.hosts.push(ask);
                Ok(())
            })
            .unwrap();
        let asks = run_on_host(vault.clone(), "h4".into(), "true".into(), Duration::from_secs(20)).await;
        assert!(asks.error.as_deref().unwrap_or("").contains("asks for a password"), "{asks:?}");

        // 4. SFTP: write, read back, list, delete.
        let sftp = mgr.sftp(&id).await.unwrap();
        assert_eq!(sftp.home, "/home/tester");
        sftp.write_text("/home/tester/notes.txt", "hello\nworld\n").await.unwrap();
        assert_eq!(sftp.read_text("/home/tester/notes.txt", 1 << 20).await.unwrap(), "hello\nworld\n");
        sftp.mkdir("/home/tester/dir").await.unwrap();
        sftp.write_text("/home/tester/dir/a.txt", "a").await.unwrap();
        let names: Data = Default::default();
        let n2 = names.clone();
        let list_ch: Channel<ListEvent> = Channel::new(move |body| {
            if let InvokeResponseBody::Json(s) = body {
                n2.lock().unwrap().extend(s.as_bytes());
            }
            Ok(())
        });
        let listed = sftp.list("~", "t1", &list_ch).await.unwrap();
        assert_eq!(listed.path, "/home/tester");
        let names = String::from_utf8_lossy(&names.lock().unwrap()).to_string();
        assert!(names.contains("notes.txt") && names.contains("\"dir\""), "listing: {names}");
        assert_eq!(sftp.delete(&["/home/tester/dir".into(), "/home/tester/notes.txt".into()], "t2").await.unwrap(), 3);
        assert!(sftp.stat("/home/tester/dir").await.is_err());

        // 4b. Pipelined upload and download of a file that ends mid-chunk.
        let dir = std::env::temp_dir().join(format!("notley-e2e-{}", new_id()));
        std::fs::create_dir_all(dir.join("out")).unwrap();
        let payload: Vec<u8> = (0..5_000_003u32).map(|i| (i.wrapping_mul(2654435761) >> 24) as u8).collect();
        std::fs::write(dir.join("blob.bin"), &payload).unwrap();
        let done: Events = Default::default();
        let d2 = done.clone();
        let tx_ch: Channel<crate::sftp::TransferEvent> = Channel::new(move |body| {
            if let InvokeResponseBody::Json(s) = body {
                d2.lock().unwrap().push(serde_json::from_str(&s).unwrap());
            }
            Ok(())
        });
        sftp.upload(&[dir.join("blob.bin")], "/home/tester", "up", &tx_ch).await;
        sftp.download(&["/home/tester/blob.bin".into()], &dir.join("out"), "down", &tx_ch).await;
        let finished: Vec<Value> = done.lock().unwrap().iter().filter(|e| e["type"] != "progress").cloned().collect();
        assert!(finished.iter().all(|e| e["type"] == "done"), "transfers: {finished:?}");
        assert_eq!(std::fs::read(dir.join("out").join("blob.bin")).unwrap(), payload, "round trip");
        let _ = std::fs::remove_dir_all(&dir);

        // 5. Forwards start on connect: local -L and SOCKS -D both reach the server's sshd.
        until(&mgr, &id, &events, |e| e["type"] == "forwards" && e["list"].as_array().map(|l| l.iter().all(|f| f["active"] == true)).unwrap_or(false)).await;
        let mut tcp = tokio::net::TcpStream::connect(("127.0.0.1", local_port)).await.unwrap();
        assert!(read_banner(&mut tcp).await.starts_with("SSH-2.0-OpenSSH"), "local forward");
        let mut s = tokio::net::TcpStream::connect(("127.0.0.1", socks_port)).await.unwrap();
        s.write_all(&[5, 1, 0]).await.unwrap();
        let mut b = [0u8; 2];
        s.read_exact(&mut b).await.unwrap();
        assert_eq!(b, [5, 0]);
        let mut req5 = vec![5, 1, 0, 3, 9];
        req5.extend(b"localhost");
        req5.extend(22u16.to_be_bytes());
        s.write_all(&req5).await.unwrap();
        let mut rep = [0u8; 10];
        s.read_exact(&mut rep).await.unwrap();
        assert_eq!(rep[1], 0, "SOCKS connect succeeded");
        assert!(read_banner(&mut s).await.starts_with("SSH-2.0-OpenSSH"), "SOCKS forward");

        // 6. A second session through h1 as a jump host.
        let (data_ch2, ev_ch2, data2, events2) = channels();
        let id2 = mgr.connect(vault.clone(), req("h2"), data_ch2, ev_ch2);
        let connected = until(&mgr, &id2, &events2, |e| e["type"] == "connected").await;
        assert_eq!(connected["via"][0], "box");
        mgr.write(&id2, b"echo jumped-$((6*7))\n".to_vec()).unwrap();
        output_contains(&data2, "jumped-42").await;

        // 7. Close both.
        mgr.close(&id2).unwrap();
        mgr.close(&id).unwrap();
        until(&mgr, &id, &events, |e| e["type"] == "closed").await;
        let _ = std::fs::remove_file(path);
    }
}

// ---------- running commands on many hosts ----------

/// Run `command` on an exec channel and collect its output (capped).
async fn exec_on(handle: &Handle<Client>, command: &str, cap: usize) -> AppResult<ExecResult> {
    let mut ch = handle.channel_open_session().await?;
    ch.exec(true, command).await?;
    let mut out = ExecResult::default();
    while let Some(msg) = ch.wait().await {
        match msg {
            ChannelMsg::Data { data } if out.stdout.len() < cap => out.stdout.push_str(&String::from_utf8_lossy(&data)),
            ChannelMsg::ExtendedData { data, .. } if out.stderr.len() < cap => out.stderr.push_str(&String::from_utf8_lossy(&data)),
            ChannelMsg::ExitStatus { exit_status } => out.code = Some(exit_status),
            ChannelMsg::Close => break,
            _ => {}
        }
    }
    Ok(out)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostRun {
    pub host_id: String,
    pub code: Option<u32>,
    pub stdout: String,
    pub stderr: String,
    pub error: Option<String>,
    pub millis: u64,
}

/// Run one command on a saved host with no terminal and no prompts: the host
/// needs a trusted host key and a saved key, saved password or agent key.
pub async fn run_on_host(vault: Arc<Vault>, host_id: String, command: String, timeout: Duration) -> HostRun {
    let start = std::time::Instant::now();
    let (entry, mut rx) = Entry::new(Channel::new(|_| Ok(())), false);
    let req = ConnectRequest { host_id: Some(host_id.clone()), address: String::new(), port: 0, username: String::new(), cols: 80, rows: 24 };
    let work = async {
        let c = connect_chain(&vault, &entry, &req, &mut rx)
            .await?
            .ok_or_else(|| AppError::Ssh("This host asks for a password. Save one (or use a key or your agent) to run commands on it in the background.".into()))?;
        let out = exec_on(&c.handle, &command, 512 * 1024).await;
        let _ = c.handle.disconnect(Disconnect::ByApplication, "", "en").await;
        for j in entry.jumps.lock().unwrap().drain(..) {
            tokio::spawn(async move {
                let _ = j.disconnect(Disconnect::ByApplication, "", "en").await;
            });
        }
        out
    };
    let result = match tokio::time::timeout(timeout, work).await {
        Ok(r) => r,
        Err(_) => Err(AppError::Ssh(format!("Timed out after {}s.", timeout.as_secs()))),
    };
    let millis = start.elapsed().as_millis() as u64;
    match result {
        Ok(o) => HostRun { host_id, code: o.code, stdout: o.stdout, stderr: o.stderr, error: None, millis },
        Err(e) => HostRun { host_id, code: None, stdout: String::new(), stderr: String::new(), error: Some(e.to_string()), millis },
    }
}

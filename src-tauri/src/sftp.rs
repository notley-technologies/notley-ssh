//! SFTP over an existing SSH connection.
//!
//! Each SSH session lazily opens one SFTP channel. Requests are pipelined: the
//! raw session matches replies by id, so directory listings stream batches to
//! the UI as they arrive, and transfers keep several chunks in flight instead of
//! waiting a full round trip per chunk (which matters on slow links and NFS).

use crate::error::{AppError, AppResult};
use russh_sftp::client::error::Error as SftpError;
use russh_sftp::client::RawSftpSession;
use russh_sftp::protocol::{FileAttributes, OpenFlags, StatusCode};
use serde::Serialize;
use std::collections::{HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::ipc::Channel;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const IN_FLIGHT: usize = 16;
const DEFAULT_CHUNK: u32 = 32 * 1024;
const MAX_CHUNK: u64 = 255 * 1024;
const BATCH: usize = 1500;
const BATCH_INTERVAL: Duration = Duration::from_millis(60);

impl From<SftpError> for AppError {
    fn from(e: SftpError) -> Self {
        match e {
            SftpError::Status(s) => AppError::Ssh(match s.status_code {
                StatusCode::NoSuchFile => "No such file or folder".into(),
                StatusCode::PermissionDenied => "Permission denied".into(),
                _ if !s.error_message.is_empty() => s.error_message,
                code => format!("{code}"),
            }),
            other => AppError::Ssh(other.to_string()),
        }
    }
}

fn is_eof(e: &SftpError) -> bool {
    matches!(e, SftpError::Status(s) if s.status_code == StatusCode::Eof)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub name: String,
    /// "dir", "file", "link" or "other"
    pub kind: &'static str,
    pub size: u64,
    pub mtime: u32,
    pub perm: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub user: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    /// For links: what the target is ("dir", "file", "broken").
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target: Option<&'static str>,
}

fn kind_of(perm: Option<u32>) -> &'static str {
    match perm.unwrap_or(0) & 0o170000 {
        0o040000 => "dir",
        0o100000 => "file",
        0o120000 => "link",
        _ => "other",
    }
}

fn entry(name: String, a: &FileAttributes) -> Entry {
    Entry {
        name,
        kind: kind_of(a.permissions),
        size: a.size.unwrap_or(0),
        mtime: a.mtime.unwrap_or(0),
        perm: a.permissions.unwrap_or(0) & 0o7777,
        user: a.user.clone().filter(|u| !u.is_empty()),
        group: a.group.clone().filter(|g| !g.is_empty()),
        target: None,
    }
}

/// Owner and group names from `ls -l`-style longname, when the server sends them.
fn owner_from_longname(longname: &str) -> Option<(String, String)> {
    let mut parts = longname.split_whitespace();
    let _mode = parts.next()?;
    let _links = parts.next()?;
    let user = parts.next()?.to_string();
    let group = parts.next()?.to_string();
    Some((user, group))
}

pub fn join(dir: &str, name: &str) -> String {
    if dir.ends_with('/') {
        format!("{dir}{name}")
    } else {
        format!("{dir}/{name}")
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ListEvent {
    Batch { entries: Vec<Entry> },
    /// Resolved symlink targets, sent after the listing.
    Links { targets: Vec<(String, &'static str)> },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ListResult {
    pub path: String,
    pub count: usize,
    pub cancelled: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum TransferEvent {
    #[serde(rename_all = "camelCase")]
    Progress { bytes: u64, total: u64, file: String, files_done: u32 },
    #[serde(rename_all = "camelCase")]
    Done {
        bytes: u64,
        files: u32,
        /// The first top-level file or folder written (downloads only).
        #[serde(skip_serializing_if = "Option::is_none")]
        local: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    Failed { message: String },
    Cancelled,
}

pub struct Sftp {
    raw: Arc<RawSftpSession>,
    pub home: String,
    chunk_read: u32,
    chunk_write: u32,
    cancelled: Mutex<HashSet<String>>,
}

impl Sftp {
    pub async fn open(channel: russh::Channel<russh::client::Msg>) -> AppResult<Self> {
        channel.request_subsystem(true, "sftp").await?;
        let raw = RawSftpSession::new(channel.into_stream());
        raw.init().await?;
        raw.set_timeout(60);
        let (chunk_read, chunk_write) = match raw.limits().await {
            Ok(l) => (
                l.max_read_len.clamp(4096, MAX_CHUNK) as u32,
                l.max_write_len.clamp(4096, MAX_CHUNK) as u32,
            ),
            Err(_) => (DEFAULT_CHUNK, DEFAULT_CHUNK),
        };
        let home = raw
            .realpath(".")
            .await
            .ok()
            .and_then(|n| n.files.into_iter().next())
            .map(|f| f.filename.clone())
            .unwrap_or_else(|| "/".into());
        Ok(Sftp {
            raw: Arc::new(raw),
            home,
            chunk_read,
            chunk_write,
            cancelled: Mutex::new(HashSet::new()),
        })
    }

    pub fn cancel(&self, token: &str) {
        self.cancelled.lock().unwrap().insert(token.to_string());
    }

    fn take_cancel(&self, token: &str) -> bool {
        self.cancelled.lock().unwrap().remove(token)
    }

    fn is_cancelled(&self, token: &str) -> bool {
        self.cancelled.lock().unwrap().contains(token)
    }

    /// Expand `~` and make a path absolute and canonical.
    pub async fn resolve(&self, path: &str) -> AppResult<String> {
        let p = if path == "~" || path.is_empty() {
            self.home.clone()
        } else if let Some(rest) = path.strip_prefix("~/") {
            join(&self.home, rest)
        } else if path.starts_with('/') {
            path.to_string()
        } else {
            join(&self.home, path)
        };
        let name = self.raw.realpath(p).await?;
        name.files
            .into_iter()
            .next()
            .map(|f| f.filename.clone())
            .ok_or_else(|| AppError::Ssh("The server didn't resolve that path".into()))
    }

    pub async fn stat(&self, path: &str) -> AppResult<Entry> {
        let a = self.raw.stat(path.to_string()).await?;
        let name = path.rsplit('/').next().unwrap_or(path).to_string();
        Ok(entry(name, &a.attrs))
    }

    /// Stream a directory listing in batches. Returns the canonical path.
    pub async fn list(&self, path: &str, token: &str, events: &Channel<ListEvent>) -> AppResult<ListResult> {
        let path = self.resolve(path).await?;
        let handle = self.raw.opendir(path.clone()).await?.handle;
        let mut batch: Vec<Entry> = Vec::with_capacity(256);
        let mut links: Vec<String> = vec![];
        let mut count = 0usize;
        let mut last_send = Instant::now();
        let mut cancelled = false;
        let result: AppResult<()> = async {
            loop {
                if self.is_cancelled(token) {
                    cancelled = true;
                    break;
                }
                let name = match self.raw.readdir(handle.clone()).await {
                    Ok(n) => n,
                    Err(e) if is_eof(&e) => break,
                    Err(e) => return Err(e.into()),
                };
                for f in name.files {
                    let n = f.filename.clone();
                    if n == "." || n == ".." {
                        continue;
                    }
                    let mut e = entry(n, &f.attrs);
                    if e.user.is_none() {
                        if let Some((u, g)) = owner_from_longname(&f.longname) {
                            e.user = Some(u);
                            e.group = Some(g);
                        }
                    }
                    if e.kind == "link" {
                        links.push(e.name.clone());
                    }
                    batch.push(e);
                    count += 1;
                }
                if batch.len() >= BATCH || (!batch.is_empty() && last_send.elapsed() >= BATCH_INTERVAL) {
                    let _ = events.send(ListEvent::Batch { entries: std::mem::take(&mut batch) });
                    last_send = Instant::now();
                }
            }
            Ok(())
        }
        .await;
        let _ = self.raw.close(handle).await;
        result?;
        if !batch.is_empty() {
            let _ = events.send(ListEvent::Batch { entries: batch });
        }
        if !cancelled && !links.is_empty() {
            self.resolve_links(&path, links, events).await;
        }
        self.take_cancel(token);
        Ok(ListResult { path, count, cancelled })
    }

    /// Stat symlink targets concurrently so links to folders open as folders.
    async fn resolve_links(&self, dir: &str, links: Vec<String>, events: &Channel<ListEvent>) {
        let mut queue: VecDeque<String> = links.into_iter().take(2000).collect();
        let mut running = tokio::task::JoinSet::new();
        let mut out = vec![];
        loop {
            while running.len() < IN_FLIGHT {
                let Some(name) = queue.pop_front() else { break };
                let raw = self.raw.clone();
                let full = join(dir, &name);
                running.spawn(async move {
                    let kind = match raw.stat(full).await {
                        Ok(a) => match kind_of(a.attrs.permissions) {
                            "dir" => "dir",
                            _ => "file",
                        },
                        Err(_) => "broken",
                    };
                    (name, kind)
                });
            }
            match running.join_next().await {
                Some(Ok(r)) => out.push(r),
                Some(Err(_)) => {}
                None => break,
            }
            if out.len() >= 200 {
                let _ = events.send(ListEvent::Links { targets: std::mem::take(&mut out) });
            }
        }
        if !out.is_empty() {
            let _ = events.send(ListEvent::Links { targets: out });
        }
    }

    pub async fn mkdir(&self, path: &str) -> AppResult<()> {
        self.raw.mkdir(path.to_string(), FileAttributes::default()).await?;
        Ok(())
    }

    pub async fn touch(&self, path: &str) -> AppResult<()> {
        let h = self
            .raw
            .open(path.to_string(), OpenFlags::WRITE | OpenFlags::CREATE | OpenFlags::EXCLUDE, FileAttributes::default())
            .await?;
        self.raw.close(h.handle).await?;
        Ok(())
    }

    pub async fn rename(&self, from: &str, to: &str) -> AppResult<()> {
        self.raw.rename(from.to_string(), to.to_string()).await?;
        Ok(())
    }

    pub async fn chmod(&self, path: &str, mode: u32) -> AppResult<()> {
        let attrs = FileAttributes {
            permissions: Some(mode & 0o7777),
            ..Default::default()
        };
        self.raw.setstat(path.to_string(), attrs).await?;
        Ok(())
    }

    /// Read a whole text file (for the editor). Refuses binary and huge files.
    pub async fn read_text(&self, path: &str, max: u64) -> AppResult<String> {
        let a = self.raw.stat(path.to_string()).await?;
        let size = a.attrs.size.unwrap_or(0);
        if size > max {
            return Err(AppError::Invalid(format!("That file is {} MB; the editor opens files up to {} MB.", size / 1_048_576, max / 1_048_576)));
        }
        let h = self.raw.open(path.to_string(), OpenFlags::READ, FileAttributes::default()).await?.handle;
        let mut buf = Vec::with_capacity(size as usize);
        let mut offset = 0u64;
        let result: AppResult<()> = async {
            loop {
                match self.raw.read(h.clone(), offset, self.chunk_read).await {
                    Ok(d) if !d.data.is_empty() => {
                        offset += d.data.len() as u64;
                        buf.extend_from_slice(&d.data);
                        if offset > max {
                            return Err(AppError::Invalid("That file is too large for the editor.".into()));
                        }
                    }
                    Ok(_) => return Ok(()),
                    Err(e) if is_eof(&e) => return Ok(()),
                    Err(e) => return Err(e.into()),
                }
            }
        }
        .await;
        let _ = self.raw.close(h).await;
        result?;
        if buf.iter().take(8192).any(|&b| b == 0) {
            return Err(AppError::Invalid("That looks like a binary file.".into()));
        }
        String::from_utf8(buf).map_err(|_| AppError::Invalid("That file isn't UTF-8 text.".into()))
    }

    /// Overwrite a file in place, which keeps its owner and permissions.
    pub async fn write_text(&self, path: &str, content: &str) -> AppResult<()> {
        let h = self
            .raw
            .open(path.to_string(), OpenFlags::WRITE | OpenFlags::CREATE | OpenFlags::TRUNCATE, FileAttributes::default())
            .await?
            .handle;
        let chunk = self.chunk_write as usize;
        let mut offset = 0u64;
        let result: AppResult<()> = async {
            for part in content.as_bytes().chunks(chunk.max(1)) {
                self.raw.write(h.clone(), offset, part.to_vec()).await?;
                offset += part.len() as u64;
            }
            Ok(())
        }
        .await;
        let _ = self.raw.close(h).await;
        result
    }

    /// Delete files and folders (folders recursively). Symlinks are removed, never followed.
    pub async fn delete(&self, paths: &[String], token: &str) -> AppResult<u32> {
        let mut removed = 0u32;
        for p in paths {
            removed += self.delete_one(p, token).await?;
        }
        self.take_cancel(token);
        Ok(removed)
    }

    async fn delete_one(&self, path: &str, token: &str) -> AppResult<u32> {
        if path == "/" || path.trim().is_empty() || path == self.home {
            return Err(AppError::Invalid("Refusing to delete that folder.".into()));
        }
        let a = self.raw.lstat(path.to_string()).await?;
        if kind_of(a.attrs.permissions) != "dir" {
            self.raw.remove(path.to_string()).await?;
            return Ok(1);
        }
        // Depth-first, without recursion, so deep trees don't grow the stack.
        let mut removed = 0u32;
        let mut stack: Vec<(String, bool)> = vec![(path.to_string(), false)];
        while let Some((dir, visited)) = stack.pop() {
            if self.is_cancelled(token) {
                return Err(AppError::Invalid("Cancelled".into()));
            }
            if visited {
                self.raw.rmdir(dir.clone()).await?;
                removed += 1;
                continue;
            }
            stack.push((dir.clone(), true));
            let h = self.raw.opendir(dir.clone()).await?.handle;
            let mut files = vec![];
            loop {
                match self.raw.readdir(h.clone()).await {
                    Ok(n) => files.extend(n.files),
                    Err(e) if is_eof(&e) => break,
                    Err(e) => {
                        let _ = self.raw.close(h.clone()).await;
                        return Err(e.into());
                    }
                }
            }
            let _ = self.raw.close(h).await;
            for f in files {
                let n = f.filename.clone();
                if n == "." || n == ".." {
                    continue;
                }
                let full = join(&dir, &n);
                if kind_of(f.attrs.permissions) == "dir" {
                    stack.push((full, false));
                } else {
                    self.raw.remove(full).await?;
                    removed += 1;
                }
            }
        }
        Ok(removed)
    }

    /// Download files or folders into a local folder.
    pub async fn download(&self, remotes: &[String], local_dir: &Path, token: &str, events: &Channel<TransferEvent>) {
        let mut p = Progress::new(events);
        // Size everything first so progress is meaningful.
        let mut plan: Vec<(String, PathBuf, u64)> = vec![];
        let mut dirs: Vec<PathBuf> = vec![];
        let mut first: Option<PathBuf> = None;
        for r in remotes {
            let before = (plan.len(), dirs.len());
            if let Err(e) = self.plan_download(r, local_dir, &mut plan, &mut dirs).await {
                let _ = events.send(TransferEvent::Failed { message: e.to_string() });
                return;
            }
            if first.is_none() {
                first = dirs.get(before.1).cloned().or_else(|| plan.get(before.0).map(|x| x.1.clone()));
            }
        }
        p.total = plan.iter().map(|x| x.2).sum();
        for d in &dirs {
            if let Err(e) = tokio::fs::create_dir_all(d).await {
                let _ = events.send(TransferEvent::Failed { message: e.to_string() });
                return;
            }
        }
        for (remote, local, size) in plan {
            match self.download_file(&remote, &local, size, token, &mut p).await {
                Ok(()) => p.files += 1,
                Err(e) => {
                    let _ = tokio::fs::remove_file(&local).await;
                    let cancelled = self.take_cancel(token);
                    let _ = events.send(if cancelled { TransferEvent::Cancelled } else { TransferEvent::Failed { message: e.to_string() } });
                    return;
                }
            }
        }
        self.take_cancel(token);
        let _ = events.send(TransferEvent::Done {
            bytes: p.bytes,
            files: p.files,
            local: first.map(|f| f.display().to_string()),
        });
    }

    async fn plan_download(&self, remote: &str, local_dir: &Path, plan: &mut Vec<(String, PathBuf, u64)>, dirs: &mut Vec<PathBuf>) -> AppResult<()> {
        let name = remote.trim_end_matches('/').rsplit('/').next().unwrap_or("download").to_string();
        let a = self.raw.stat(remote.to_string()).await?;
        if kind_of(a.attrs.permissions) != "dir" {
            plan.push((remote.to_string(), unique_path(&local_dir.join(safe_name(&name))), a.attrs.size.unwrap_or(0)));
            return Ok(());
        }
        let root = unique_path(&local_dir.join(safe_name(&name)));
        let mut stack = vec![(remote.to_string(), root)];
        while let Some((rdir, ldir)) = stack.pop() {
            dirs.push(ldir.clone());
            let h = self.raw.opendir(rdir.clone()).await?.handle;
            loop {
                let n = match self.raw.readdir(h.clone()).await {
                    Ok(n) => n,
                    Err(e) if is_eof(&e) => break,
                    Err(e) => return Err(e.into()),
                };
                for f in n.files {
                    let fname = f.filename.clone();
                    if fname == "." || fname == ".." {
                        continue;
                    }
                    let full = join(&rdir, &fname);
                    let lpath = ldir.join(safe_name(&fname));
                    match kind_of(f.attrs.permissions) {
                        "dir" => stack.push((full, lpath)),
                        "file" => plan.push((full, lpath, f.attrs.size.unwrap_or(0))),
                        _ => {} // links and devices are skipped in folder downloads
                    }
                }
            }
            let _ = self.raw.close(h).await;
        }
        Ok(())
    }

    async fn download_file(&self, remote: &str, local: &Path, size: u64, token: &str, p: &mut Progress<'_>) -> AppResult<()> {
        p.file = remote.to_string();
        let h = self.raw.open(remote.to_string(), OpenFlags::READ, FileAttributes::default()).await?.handle;
        let mut out = tokio::fs::File::create(local).await?;
        let result = self.read_into(&h, &mut out, size, token, p).await;
        let _ = self.raw.close(h).await;
        out.flush().await?;
        result
    }

    /// Read a remote file into `out`: IN_FLIGHT reads outstanding, written in order.
    async fn read_into(
        &self,
        h: &russh_sftp::protocol::SftpHandle,
        out: &mut tokio::fs::File,
        size: u64,
        token: &str,
        p: &mut Progress<'_>,
    ) -> AppResult<()> {
        let chunk = self.chunk_read as u64;
        // Size 0 can mean "unknown" (procfs and friends): read sequentially to EOF.
        if size == 0 {
            let mut offset = 0u64;
            loop {
                match self.raw.read(h.clone(), offset, chunk as u32).await {
                    Ok(d) if !d.data.is_empty() => {
                        out.write_all(&d.data).await?;
                        offset += d.data.len() as u64;
                        p.add(d.data.len() as u64);
                    }
                    Ok(_) => return Ok(()),
                    Err(e) if is_eof(&e) => return Ok(()),
                    Err(e) => return Err(e.into()),
                }
            }
        }
        let mut queue: VecDeque<(u64, tokio::task::JoinHandle<Result<Vec<u8>, SftpError>>)> = VecDeque::new();
        let mut next = 0u64;
        let result: AppResult<()> = async {
            loop {
                while queue.len() < IN_FLIGHT && next < size {
                    let raw = self.raw.clone();
                    let handle = h.clone();
                    let off = next;
                    let len = chunk.min(size - off) as u32;
                    queue.push_back((off, tokio::spawn(async move { raw.read(handle, off, len).await.map(|d| d.data) })));
                    next += chunk;
                }
                let Some((offset, task)) = queue.pop_front() else { return Ok(()) };
                if self.is_cancelled(token) {
                    return Err(AppError::Invalid("Cancelled".into()));
                }
                let want = chunk.min(size - offset);
                let mut got = match task.await.map_err(|e| AppError::Ssh(e.to_string()))? {
                    Ok(d) => {
                        out.write_all(&d).await?;
                        d.len() as u64
                    }
                    // The file shrank while we read it.
                    Err(e) if is_eof(&e) => return Ok(()),
                    Err(e) => return Err(e.into()),
                };
                // Servers may return less than asked: fetch the gap before the next chunk.
                while got < want {
                    match self.raw.read(h.clone(), offset + got, (want - got) as u32).await {
                        Ok(d) if !d.data.is_empty() => {
                            out.write_all(&d.data).await?;
                            got += d.data.len() as u64;
                        }
                        Ok(_) => return Ok(()),
                        Err(e) if is_eof(&e) => return Ok(()),
                        Err(e) => return Err(e.into()),
                    }
                }
                p.add(got);
            }
        }
        .await;
        for (_, t) in queue.drain(..) {
            t.abort();
        }
        result
    }
    /// Upload local files or folders into a remote folder.
    pub async fn upload(&self, locals: &[PathBuf], remote_dir: &str, token: &str, events: &Channel<TransferEvent>) {
        let mut p = Progress::new(events);
        let mut plan: Vec<(PathBuf, String, u64)> = vec![];
        let mut dirs: Vec<String> = vec![];
        for l in locals {
            if let Err(e) = plan_upload(l, remote_dir, &mut plan, &mut dirs) {
                let _ = events.send(TransferEvent::Failed { message: e.to_string() });
                return;
            }
        }
        p.total = plan.iter().map(|x| x.2).sum();
        for d in &dirs {
            if let Err(e) = self.raw.mkdir(d.clone(), FileAttributes::default()).await {
                // Fine if it already exists.
                if self.raw.stat(d.clone()).await.is_err() {
                    let _ = events.send(TransferEvent::Failed { message: AppError::from(e).to_string() });
                    return;
                }
            }
        }
        for (local, remote, _) in plan {
            match self.upload_file(&local, &remote, token, &mut p).await {
                Ok(()) => p.files += 1,
                Err(e) => {
                    let cancelled = self.take_cancel(token);
                    if cancelled {
                        let _ = self.raw.remove(remote).await;
                    }
                    let _ = events.send(if cancelled { TransferEvent::Cancelled } else { TransferEvent::Failed { message: e.to_string() } });
                    return;
                }
            }
        }
        self.take_cancel(token);
        let _ = events.send(TransferEvent::Done { bytes: p.bytes, files: p.files, local: None });
    }

    async fn upload_file(&self, local: &Path, remote: &str, token: &str, p: &mut Progress<'_>) -> AppResult<()> {
        p.file = remote.to_string();
        let mut file = tokio::fs::File::open(local).await?;
        let h = self
            .raw
            .open(remote.to_string(), OpenFlags::WRITE | OpenFlags::CREATE | OpenFlags::TRUNCATE, FileAttributes::default())
            .await?
            .handle;
        let chunk = self.chunk_write as usize;
        let mut offset = 0u64;
        let mut running: VecDeque<(usize, tokio::task::JoinHandle<Result<(), SftpError>>)> = VecDeque::new();
        let result: AppResult<()> = async {
            loop {
                if self.is_cancelled(token) {
                    return Err(AppError::Invalid("Cancelled".into()));
                }
                let mut buf = vec![0u8; chunk];
                let mut n = 0;
                while n < chunk {
                    let r = file.read(&mut buf[n..]).await?;
                    if r == 0 {
                        break;
                    }
                    n += r;
                }
                if n == 0 {
                    break;
                }
                buf.truncate(n);
                let raw = self.raw.clone();
                let handle = h.clone();
                let off = offset;
                running.push_back((n, tokio::spawn(async move { raw.write(handle, off, buf).await.map(|_| ()) })));
                offset += n as u64;
                while running.len() >= IN_FLIGHT {
                    let (len, t) = running.pop_front().unwrap();
                    t.await.map_err(|e| AppError::Ssh(e.to_string()))??;
                    p.add(len as u64);
                }
            }
            while let Some((len, t)) = running.pop_front() {
                t.await.map_err(|e| AppError::Ssh(e.to_string()))??;
                p.add(len as u64);
            }
            Ok(())
        }
        .await;
        for (_, t) in running.drain(..) {
            t.abort();
        }
        let _ = self.raw.close(h).await;
        result
    }
}

fn plan_upload(local: &Path, remote_dir: &str, plan: &mut Vec<(PathBuf, String, u64)>, dirs: &mut Vec<String>) -> AppResult<()> {
    let name = local
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .ok_or_else(|| AppError::Invalid("Can't upload that path".into()))?;
    let meta = std::fs::metadata(local)?;
    let remote = join(remote_dir, &name);
    if meta.is_file() {
        plan.push((local.to_path_buf(), remote, meta.len()));
        return Ok(());
    }
    if !meta.is_dir() {
        return Ok(());
    }
    dirs.push(remote.clone());
    let mut stack = vec![(local.to_path_buf(), remote)];
    while let Some((ldir, rdir)) = stack.pop() {
        for e in std::fs::read_dir(&ldir)?.flatten() {
            let m = match e.metadata() {
                Ok(m) => m,
                Err(_) => continue,
            };
            let r = join(&rdir, &e.file_name().to_string_lossy());
            if m.is_dir() {
                dirs.push(r.clone());
                stack.push((e.path(), r));
            } else if m.is_file() {
                plan.push((e.path(), r, m.len()));
            }
        }
    }
    Ok(())
}

/// Characters Windows forbids in file names.
fn safe_name(name: &str) -> String {
    name.chars()
        .map(|c| if matches!(c, '<' | '>' | ':' | '"' | '\\' | '|' | '?' | '*') || c.is_control() { '_' } else { c })
        .collect()
}

/// `file.txt` -> `file (1).txt` if it exists, so downloads never overwrite.
fn unique_path(p: &Path) -> PathBuf {
    if !p.exists() {
        return p.to_path_buf();
    }
    let stem = p.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let ext = p.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    for i in 1..10_000 {
        let c = p.with_file_name(format!("{stem} ({i}){ext}"));
        if !c.exists() {
            return c;
        }
    }
    p.to_path_buf()
}

struct Progress<'a> {
    events: &'a Channel<TransferEvent>,
    bytes: u64,
    total: u64,
    files: u32,
    file: String,
    last: Instant,
}

impl<'a> Progress<'a> {
    fn new(events: &'a Channel<TransferEvent>) -> Self {
        Progress { events, bytes: 0, total: 0, files: 0, file: String::new(), last: Instant::now() - Duration::from_secs(1) }
    }
    fn add(&mut self, n: u64) {
        self.bytes += n;
        if self.last.elapsed() >= Duration::from_millis(100) {
            self.last = Instant::now();
            let _ = self.events.send(TransferEvent::Progress {
                bytes: self.bytes,
                total: self.total,
                file: self.file.clone(),
                files_done: self.files,
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn helpers() {
        assert_eq!(join("/", "a"), "/a");
        assert_eq!(join("/x", "a"), "/x/a");
        assert_eq!(kind_of(Some(0o040755)), "dir");
        assert_eq!(kind_of(Some(0o120777)), "link");
        assert_eq!(kind_of(Some(0o100644)), "file");
        assert_eq!(safe_name("a:b?.txt"), "a_b_.txt");
        assert_eq!(
            owner_from_longname("-rw-r--r--    1 root     wheel        0 Jan  1 00:00 x"),
            Some(("root".into(), "wheel".into()))
        );
    }
}

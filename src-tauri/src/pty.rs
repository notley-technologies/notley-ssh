//! Local shells (PowerShell, cmd, Git Bash, WSL, or the login shell) in a PTY.

use crate::error::{AppError, AppResult};
use crate::vault::new_id;
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::ipc::{Channel, InvokeResponseBody};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellInfo {
    pub id: String,
    pub name: String,
    pub program: String,
    pub args: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum PtyEvent {
    #[serde(rename_all = "camelCase")]
    Exit { code: Option<u32> },
}

struct PtySession {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
}

#[derive(Default)]
pub struct PtyManager {
    sessions: Arc<Mutex<HashMap<String, PtySession>>>,
}

#[cfg(windows)]
fn which(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path) {
        let p = dir.join(name);
        if p.is_file() {
            return Some(p);
        }
    }
    None
}

/// Shells available on this computer.
pub fn detect() -> Vec<ShellInfo> {
    let mut out = vec![];
    fn add(out: &mut Vec<ShellInfo>, id: &str, name: &str, program: PathBuf, args: &[&str]) {
        out.push(ShellInfo {
            id: id.into(),
            name: name.into(),
            program: program.display().to_string(),
            args: args.iter().map(|s| s.to_string()).collect(),
        })
    }
    #[cfg(windows)]
    {
        let pf = std::env::var("ProgramFiles").unwrap_or_else(|_| r"C:\Program Files".into());
        let pwsh = which("pwsh.exe").or_else(|| Some(PathBuf::from(format!(r"{pf}\PowerShell\7\pwsh.exe"))).filter(|p| p.exists()));
        if let Some(p) = pwsh {
            add(&mut out, "pwsh", "PowerShell", p, &["-NoLogo"]);
        }
        if let Some(p) = which("powershell.exe") {
            add(&mut out, "powershell", "Windows PowerShell", p, &["-NoLogo"]);
        }
        if let Some(p) = which("cmd.exe") {
            add(&mut out, "cmd", "Command Prompt", p, &[]);
        }
        let git_bash = PathBuf::from(format!(r"{pf}\Git\bin\bash.exe"));
        if git_bash.exists() {
            add(&mut out, "git-bash", "Git Bash", git_bash, &["--login", "-i"]);
        }
        if let Some(wsl) = which("wsl.exe") {
            for distro in wsl_distros(&wsl) {
                let id = format!("wsl:{distro}");
                add(&mut out, &id, &format!("WSL: {distro}"), wsl.clone(), &["-d", &distro, "--cd", "~"]);
            }
        }
    }
    #[cfg(unix)]
    {
        let login = std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".into());
        add(&mut out, "login", &format!("Login shell ({})", login.rsplit('/').next().unwrap_or("sh")), PathBuf::from(&login), &["-l"]);
        if let Ok(text) = std::fs::read_to_string("/etc/shells") {
            for line in text.lines().map(str::trim).filter(|l| l.starts_with('/')) {
                let name = line.rsplit('/').next().unwrap_or(line);
                if line == login || !["bash", "zsh", "fish", "nu", "pwsh"].contains(&name) || out.iter().any(|s| s.id == name) {
                    continue;
                }
                add(&mut out, name, name, PathBuf::from(line), &["-l"]);
            }
        }
    }
    out
}

#[cfg(windows)]
fn wsl_distros(wsl: &PathBuf) -> Vec<String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let Ok(out) = std::process::Command::new(wsl).args(["-l", "-q"]).creation_flags(CREATE_NO_WINDOW).output() else {
        return vec![];
    };
    // wsl.exe prints UTF-16LE.
    let words: Vec<u16> = out.stdout.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
    String::from_utf16_lossy(&words)
        .lines()
        .map(|l| l.trim().trim_matches('\0').to_string())
        .filter(|l| !l.is_empty() && !l.starts_with("docker-desktop"))
        .collect()
}

impl PtyManager {
    pub fn spawn(&self, shell_id: &str, cols: u16, rows: u16, on_data: Channel<InvokeResponseBody>, on_event: Channel<PtyEvent>) -> AppResult<String> {
        let shell = detect()
            .into_iter()
            .find(|s| s.id == shell_id)
            .ok_or_else(|| AppError::Invalid(format!("Shell not found: {shell_id}")))?;
        let pty = native_pty_system()
            .openpty(PtySize { rows: rows.max(2), cols: cols.max(2), pixel_width: 0, pixel_height: 0 })
            .map_err(|e| AppError::Invalid(e.to_string()))?;
        let mut cmd = CommandBuilder::new(&shell.program);
        cmd.args(&shell.args);
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        if let Some(home) = dirs::home_dir() {
            cmd.cwd(home);
        }
        let mut child = pty.slave.spawn_command(cmd).map_err(|e| AppError::Invalid(format!("Couldn't start {}: {e}", shell.name)))?;
        drop(pty.slave);
        let mut reader = pty.master.try_clone_reader().map_err(|e| AppError::Invalid(e.to_string()))?;
        let writer = pty.master.take_writer().map_err(|e| AppError::Invalid(e.to_string()))?;
        let killer = child.clone_killer();
        let id = new_id();
        self.sessions.lock().unwrap().insert(id.clone(), PtySession { master: pty.master, writer, killer });

        // Blocking reads on a plain thread; the PTY API is synchronous.
        let (done_tx, done_rx) = std::sync::mpsc::channel::<()>();
        std::thread::spawn(move || {
            let mut buf = vec![0u8; 16 * 1024];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        if on_data.send(InvokeResponseBody::Raw(buf[..n].to_vec())).is_err() {
                            break;
                        }
                    }
                }
            }
            let _ = done_tx.send(());
        });
        // Exit is detected by waiting on the process, not by EOF: on Windows the
        // ConPTY output pipe stays open until the pseudoconsole is closed.
        let sessions = self.sessions.clone();
        let sid = id.clone();
        std::thread::spawn(move || {
            let code = child.wait().ok().map(|st| st.exit_code());
            // Dropping the master closes the pseudoconsole and ends the reader.
            sessions.lock().unwrap().remove(&sid);
            let _ = done_rx.recv_timeout(std::time::Duration::from_secs(2));
            let _ = on_event.send(PtyEvent::Exit { code });
        });
        Ok(id)
    }

    pub fn write(&self, id: &str, data: &[u8]) -> AppResult<()> {
        let mut map = self.sessions.lock().unwrap();
        let s = map.get_mut(id).ok_or(AppError::NotFound("That shell"))?;
        s.writer.write_all(data)?;
        s.writer.flush()?;
        Ok(())
    }

    pub fn resize(&self, id: &str, cols: u16, rows: u16) -> AppResult<()> {
        let map = self.sessions.lock().unwrap();
        let s = map.get(id).ok_or(AppError::NotFound("That shell"))?;
        s.master
            .resize(PtySize { rows: rows.max(2), cols: cols.max(2), pixel_width: 0, pixel_height: 0 })
            .map_err(|e| AppError::Invalid(e.to_string()))
    }

    pub fn close(&self, id: &str) {
        if let Some(s) = self.sessions.lock().unwrap().get_mut(id) {
            let _ = s.killer.kill();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_a_shell() {
        assert!(!detect().is_empty(), "no shells detected");
    }

    #[test]
    fn runs_a_command_in_a_real_pty() {
        let shell = if cfg!(windows) { "cmd" } else { "login" };
        let out = Arc::new(Mutex::new(Vec::<u8>::new()));
        let exited = Arc::new(Mutex::new(false));
        let (o, x) = (out.clone(), exited.clone());
        let data = Channel::new(move |b| {
            if let InvokeResponseBody::Raw(b) = b {
                o.lock().unwrap().extend(b);
            }
            Ok(())
        });
        let events = Channel::new(move |_| {
            *x.lock().unwrap() = true;
            Ok(())
        });
        let mgr = PtyManager::default();
        let id = mgr.spawn(shell, 100, 30, data, events).unwrap();
        mgr.resize(&id, 120, 40).unwrap();
        // Arithmetic, so the echo of the typed command can't satisfy the check.
        let cmd = if cfg!(windows) { "set /a 6*7+1000\r\nexit\r\n" } else { "echo $((6*7+1000))\nexit\n" };
        let start = std::time::Instant::now();
        // Windows ConPTY asks where the cursor is before it starts; answer like a terminal would.
        if cfg!(windows) {
            while !String::from_utf8_lossy(&out.lock().unwrap()).contains("\x1b[6n") {
                assert!(start.elapsed().as_secs() < 10, "no cursor query from ConPTY");
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            mgr.write(&id, b"\x1b[1;1R").unwrap();
        }
        mgr.write(&id, cmd.as_bytes()).unwrap();
        while !*exited.lock().unwrap() {
            assert!(start.elapsed().as_secs() < 20, "shell didn't exit; output: {}", String::from_utf8_lossy(&out.lock().unwrap()));
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        let text = String::from_utf8_lossy(&out.lock().unwrap()).to_string();
        assert!(text.contains("1042"), "output: {text}");
    }
}

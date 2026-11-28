//! Read hosts from OpenSSH's ~/.ssh/config so they can be imported in one go.

use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ConfigHost {
    pub alias: String,
    pub host_name: String,
    pub user: String,
    pub port: u16,
    pub identity_files: Vec<String>,
    pub proxy_jump: Option<String>,
    pub forwards: Vec<ConfigForward>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ConfigForward {
    pub kind: String,
    pub bind_address: String,
    pub bind_port: u16,
    pub dest_host: String,
    pub dest_port: u16,
}

fn expand(path: &str) -> String {
    if let Some(rest) = path.strip_prefix("~/") {
        if let Some(home) = dirs::home_dir() {
            return home.join(rest).display().to_string();
        }
    }
    path.to_string()
}

/// "[bind:]port host:hostport" (LocalForward / RemoteForward)
fn parse_forward(kind: &str, args: &[&str]) -> Option<ConfigForward> {
    let (bind_address, bind_port) = split_bind(args.first()?)?;
    let dest = args.get(1)?;
    let (dest_host, dest_port) = dest.rsplit_once(':')?;
    Some(ConfigForward {
        kind: kind.into(),
        bind_address,
        bind_port,
        dest_host: dest_host.trim_matches(['[', ']']).to_string(),
        dest_port: dest_port.parse().ok()?,
    })
}

fn split_bind(s: &str) -> Option<(String, u16)> {
    match s.rsplit_once(':') {
        Some((addr, port)) => Some((addr.trim_matches(['[', ']']).to_string(), port.parse().ok()?)),
        None => Some(("127.0.0.1".into(), s.parse().ok()?)),
    }
}

pub fn parse(text: &str, base: &Path, depth: usize, out: &mut Vec<ConfigHost>) {
    let mut current: Vec<usize> = vec![];
    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let (key, rest) = match line.split_once(|c: char| c.is_whitespace() || c == '=') {
            Some((k, r)) => (k.to_lowercase(), r.trim_start_matches(|c: char| c.is_whitespace() || c == '=').trim()),
            None => continue,
        };
        let args: Vec<&str> = rest.split_whitespace().map(|a| a.trim_matches('"')).collect();
        match key.as_str() {
            "host" => {
                current.clear();
                for pat in &args {
                    // Wildcard and negated patterns aren't hosts you can connect to.
                    if pat.contains(['*', '?', '!']) {
                        continue;
                    }
                    out.push(ConfigHost { alias: pat.to_string(), port: 22, ..Default::default() });
                    current.push(out.len() - 1);
                }
            }
            "match" => current.clear(),
            "include" if depth < 4 => {
                for pat in &args {
                    let p = expand(pat);
                    let p = if Path::new(&p).is_absolute() { PathBuf::from(p) } else { base.join(p) };
                    // Simple "*" support in the last component.
                    let files: Vec<PathBuf> = if p.file_name().map(|f| f.to_string_lossy().contains('*')).unwrap_or(false) {
                        let dir = p.parent().map(Path::to_path_buf).unwrap_or_default();
                        let pat = p.file_name().unwrap().to_string_lossy().to_string();
                        let (pre, post) = pat.split_once('*').unwrap_or((&pat, ""));
                        std::fs::read_dir(&dir)
                            .map(|rd| {
                                rd.flatten()
                                    .map(|e| e.path())
                                    .filter(|f| {
                                        let n = f.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
                                        n.starts_with(pre) && n.ends_with(post)
                                    })
                                    .collect()
                            })
                            .unwrap_or_default()
                    } else {
                        vec![p]
                    };
                    for f in files {
                        if let Ok(t) = std::fs::read_to_string(&f) {
                            let saved = std::mem::take(&mut current);
                            parse(&t, base, depth + 1, out);
                            current = saved;
                        }
                    }
                }
            }
            _ => {
                for &i in &current {
                    let h = &mut out[i];
                    // First value wins, as in OpenSSH.
                    match key.as_str() {
                        "hostname" if h.host_name.is_empty() => h.host_name = rest.to_string(),
                        "user" if h.user.is_empty() => h.user = rest.to_string(),
                        "port" if h.port == 22 => h.port = rest.parse().unwrap_or(22),
                        "identityfile" => h.identity_files.push(expand(args.first().copied().unwrap_or(""))),
                        "proxyjump" if h.proxy_jump.is_none() && rest != "none" => {
                            h.proxy_jump = Some(rest.split(',').next().unwrap_or(rest).to_string())
                        }
                        "localforward" => h.forwards.extend(parse_forward("local", &args)),
                        "remoteforward" => h.forwards.extend(parse_forward("remote", &args)),
                        "dynamicforward" => {
                            if let Some((bind_address, bind_port)) = args.first().and_then(|a| split_bind(a)) {
                                h.forwards.push(ConfigForward {
                                    kind: "dynamic".into(),
                                    bind_address,
                                    bind_port,
                                    dest_host: String::new(),
                                    dest_port: 0,
                                })
                            }
                        }
                        _ => {}
                    }
                }
            }
        }
    }
}

pub fn scan() -> Vec<ConfigHost> {
    let Some(dir) = dirs::home_dir().map(|h| h.join(".ssh")) else { return vec![] };
    let Ok(text) = std::fs::read_to_string(dir.join("config")) else { return vec![] };
    let mut out = vec![];
    parse(&text, &dir, 0, &mut out);
    for h in out.iter_mut() {
        if h.host_name.is_empty() {
            h.host_name = h.alias.clone();
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_common_config() {
        let cfg = "
Host *
  ServerAliveInterval 30
Host web prod-web
  HostName 10.0.0.5
  User deploy
  Port 2222
  IdentityFile ~/.ssh/id_ed25519
  ProxyJump bastion
  LocalForward 8080 localhost:80
  DynamicForward 1080
Host bastion
  HostName=bastion.example.com
  User admin
";
        let mut out = vec![];
        parse(cfg, Path::new("."), 0, &mut out);
        assert_eq!(out.len(), 3);
        assert_eq!(out[0].alias, "web");
        assert_eq!(out[0].host_name, "10.0.0.5");
        assert_eq!(out[0].user, "deploy");
        assert_eq!(out[0].port, 2222);
        assert_eq!(out[0].proxy_jump.as_deref(), Some("bastion"));
        assert_eq!(out[0].forwards.len(), 2);
        assert_eq!(out[0].forwards[0].dest_port, 80);
        assert_eq!(out[1].alias, "prod-web");
        assert_eq!(out[2].host_name, "bastion.example.com");
    }
}

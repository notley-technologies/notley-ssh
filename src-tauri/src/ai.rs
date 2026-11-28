//! Provider-agnostic AI assistant.
//!
//! Requests go out from Rust so API keys (sealed in the vault) never reach the
//! webview. Three wire formats cover most providers:
//! - Anthropic Messages API
//! - OpenAI Chat Completions (OpenAI itself and every OpenAI-compatible server:
//!   Ollama, LM Studio, OpenRouter, Groq, Mistral, vLLM, ...)
//! - Google Gemini generateContent
//!
//! Responses stream as server-sent events and are forwarded to the UI as text deltas.

use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::sync::Mutex;
use std::time::Duration;
use tauri::ipc::Channel;
use zeroize::Zeroizing;

const ANTHROPIC_VERSION: &str = "2026-10-21";
/// Anthropic models that accept server-side refusal fallbacks (`fallbacks: "default"`).
const ANTHROPIC_FALLBACK_MODELS: &[&str] = &["claude-fable-5-2", "claude-fable-5-1", "claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5"];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderSettings {
    pub id: String,
    pub name: String,
    /// "anthropic", "openai", "azure", "gemini" or "compatible"
    pub kind: String,
    pub base_url: String,
    pub model: String,
    /// Anthropic only: low, medium, high, xhigh, max.
    #[serde(default)]
    pub effort: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum AiEvent {
    Delta { text: String },
    Done { text: String, stop: Option<String> },
}

pub struct AiManager {
    client: reqwest::Client,
    cancelled: Mutex<HashSet<String>>,
}

impl Default for AiManager {
    fn default() -> Self {
        // reqwest is built without a bundled crypto provider; use ring (already in the build).
        let _ = rustls::crypto::ring::default_provider().install_default();
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .read_timeout(Duration::from_secs(180))
            .user_agent(concat!("notley-ssh/", env!("CARGO_PKG_VERSION")))
            .build()
            .expect("HTTP client");
        AiManager { client, cancelled: Mutex::new(HashSet::new()) }
    }
}

fn trim_base(url: &str) -> &str {
    url.trim_end_matches('/')
}

/// The root of an Azure OpenAI / Foundry resource, from whatever was typed: a resource
/// name ("my-resource"), its endpoint, or any URL on it (".../openai/v1", a portal link).
pub fn azure_root(input: &str) -> String {
    let s = input.trim().trim_end_matches('/');
    if !s.contains("://") && !s.contains('.') && !s.is_empty() {
        return format!("https://{s}.openai.azure.com");
    }
    let with_scheme = if s.contains("://") { s.to_string() } else { format!("https://{s}") };
    match reqwest::Url::parse(&with_scheme) {
        Ok(u) => {
            let host = u.host_str().unwrap_or_default();
            match u.port() {
                Some(p) => format!("{}://{host}:{p}", u.scheme()),
                None => format!("{}://{host}", u.scheme()),
            }
        }
        Err(_) => with_scheme,
    }
}

/// Azure's deployments list. Microsoft no longer documents it, but resources still
/// answer it with an API key; newer API versions are tried first.
const AZURE_DEPLOYMENT_API_VERSIONS: &[&str] = &["2024-10-21", "2023-05-15", "2023-03-15-preview"];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelOption {
    /// What goes in the request's "model" field (an Azure deployment name).
    pub id: String,
    /// Extra context, e.g. the model behind an Azure deployment.
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelList {
    pub models: Vec<ModelOption>,
    /// Azure: true when these are your deployments, false when Azure only gave the
    /// region's whole model catalogue (then you type your deployment name).
    pub deployments: bool,
}

/// Pull a readable message out of a provider's error body.
fn error_text(status: reqwest::StatusCode, body: &str) -> String {
    let v: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    let msg = v["error"]["message"]
        .as_str()
        .or_else(|| v["error"].as_str())
        .or_else(|| v["message"].as_str())
        .or_else(|| v[0]["error"]["message"].as_str())
        .map(str::to_string)
        .unwrap_or_else(|| body.chars().take(300).collect());
    let hint = match status.as_u16() {
        401 | 403 => " Check the API key.",
        404 => " Check the base URL and model name.",
        429 => " The provider is rate limiting; try again shortly.",
        _ => "",
    };
    format!("{} ({}).{hint}", msg.trim().trim_end_matches('.'), status.as_u16())
}

impl AiManager {
    pub fn cancel(&self, token: &str) {
        self.cancelled.lock().unwrap().insert(token.to_string());
    }

    fn take_cancel(&self, token: &str) -> bool {
        self.cancelled.lock().unwrap().remove(token)
    }

    fn request(&self, p: &ProviderSettings, key: Option<&str>, system: &str, messages: &[ChatMessage], max_tokens: u32) -> AppResult<reqwest::RequestBuilder> {
        let base = trim_base(&p.base_url);
        if p.model.trim().is_empty() {
            return Err(AppError::Invalid("Choose a model for this provider first.".into()));
        }
        let rb = match p.kind.as_str() {
            "anthropic" => {
                let mut body = json!({
                    "model": p.model,
                    "max_tokens": max_tokens,
                    "stream": true,
                    "system": system,
                    "messages": messages.iter().map(|m| json!({"role": m.role, "content": m.content})).collect::<Vec<_>>(),
                });
                if let Some(effort) = p.effort.as_deref().filter(|e| !e.is_empty()) {
                    body["output_config"] = json!({ "effort": effort });
                }
                let fallbacks = ANTHROPIC_FALLBACK_MODELS.contains(&p.model.as_str());
                if fallbacks {
                    // If the model declines, the API retries on a suitable model in the same call.
                    body["fallbacks"] = json!("default");
                }
                let mut rb = self
                    .client
                    .post(format!("{base}/v1/messages"))
                    .header("anthropic-version", ANTHROPIC_VERSION)
                    .header("x-api-key", key.unwrap_or_default())
                    .json(&body);
                if fallbacks {
                    rb = rb.header("anthropic-beta", "server-side-fallback-2026-07-01");
                }
                rb
            }
            "openai" | "compatible" | "azure" => {
                let mut msgs = vec![json!({"role": "system", "content": system})];
                msgs.extend(messages.iter().map(|m| json!({"role": m.role, "content": m.content})));
                let mut body = json!({ "model": p.model, "stream": true, "messages": msgs });
                // OpenAI and Azure use max_completion_tokens (reasoning models reject max_tokens);
                // compatible servers expect max_tokens.
                body[if p.kind == "compatible" { "max_tokens" } else { "max_completion_tokens" }] = json!(max_tokens);
                if p.kind == "azure" {
                    // Azure's v1 API; "model" is the deployment name.
                    let root = azure_root(&p.base_url);
                    self.client
                        .post(format!("{root}/openai/v1/chat/completions"))
                        .header("api-key", key.unwrap_or_default())
                        .json(&body)
                } else {
                    let mut rb = self.client.post(format!("{base}/chat/completions")).json(&body);
                    if let Some(k) = key.filter(|k| !k.is_empty()) {
                        rb = rb.bearer_auth(k);
                    }
                    rb
                }
            }
            "gemini" => {
                let contents: Vec<Value> = messages
                    .iter()
                    .map(|m| json!({"role": if m.role == "assistant" { "model" } else { "user" }, "parts": [{"text": m.content}]}))
                    .collect();
                let body = json!({
                    "systemInstruction": {"parts": [{"text": system}]},
                    "contents": contents,
                    "generationConfig": {"maxOutputTokens": max_tokens},
                });
                let model = p.model.trim_start_matches("models/");
                self.client
                    .post(format!("{base}/v1beta/models/{model}:streamGenerateContent?alt=sse"))
                    .header("x-goog-api-key", key.unwrap_or_default())
                    .json(&body)
            }
            other => return Err(AppError::Invalid(format!("Unknown provider type: {other}"))),
        };
        Ok(rb)
    }

    /// Stream a completion. Returns the full text.
    pub async fn complete(
        &self,
        p: &ProviderSettings,
        key: Option<Zeroizing<String>>,
        system: &str,
        messages: &[ChatMessage],
        max_tokens: u32,
        token: &str,
        events: &Channel<AiEvent>,
    ) -> AppResult<String> {
        let rb = self.request(p, key.as_deref().map(|k| k.as_str()), system, messages, max_tokens)?;
        drop(key);
        let mut resp = rb.send().await.map_err(|e| AppError::Invalid(format!("Couldn't reach {}: {}", p.name, root_cause(&e))))?;
        let status = resp.status();
        if !status.is_success() {
            let body = resp.text().await.unwrap_or_default();
            return Err(AppError::Invalid(format!("{}: {}", p.name, error_text(status, &body))));
        }
        let mut buf: Vec<u8> = Vec::new();
        let mut text = String::new();
        let mut stop: Option<String> = None;
        'read: loop {
            if self.take_cancel(token) {
                stop = Some("cancelled".into());
                break;
            }
            let chunk = match resp.chunk().await {
                Ok(Some(c)) => c,
                Ok(None) => break,
                Err(e) => return Err(AppError::Invalid(format!("The response from {} was cut off: {}", p.name, root_cause(&e)))),
            };
            buf.extend_from_slice(&chunk);
            // Server-sent events are separated by a blank line.
            while let Some(pos) = find_event_end(&buf) {
                let (event, rest) = buf.split_at(pos.0);
                let event = String::from_utf8_lossy(event).to_string();
                buf = rest[pos.1..].to_vec();
                let data: String = event
                    .lines()
                    .filter_map(|l| l.strip_prefix("data:"))
                    .map(|l| l.strip_prefix(' ').unwrap_or(l))
                    .collect::<Vec<_>>()
                    .join("\n");
                if data.is_empty() {
                    continue;
                }
                if data == "[DONE]" {
                    break 'read;
                }
                let Ok(v) = serde_json::from_str::<Value>(&data) else { continue };
                let delta = parse_event(&p.kind, &v, &mut stop)?;
                if !delta.is_empty() {
                    text.push_str(&delta);
                    let _ = events.send(AiEvent::Delta { text: delta });
                }
            }
        }
        self.take_cancel(token);
        if stop.as_deref() == Some("refusal") && text.trim().is_empty() {
            text = "The model declined this request.".into();
        }
        let _ = events.send(AiEvent::Done { text: text.clone(), stop });
        Ok(text)
    }

    /// Models the provider offers, for the settings dropdown.
    pub async fn list_models(&self, kind: &str, base_url: &str, key: Option<&str>) -> AppResult<ModelList> {
        if kind == "azure" {
            return self.list_azure(base_url, key).await;
        }
        let models = self.list_catalogue(kind, base_url, key).await?;
        Ok(ModelList { models: models.into_iter().map(|id| ModelOption { id, detail: None }).collect(), deployments: false })
    }

    /// Azure: the resource's deployments when it will list them, otherwise the region's catalogue.
    async fn list_azure(&self, base_url: &str, key: Option<&str>) -> AppResult<ModelList> {
        let root = azure_root(base_url);
        if root.is_empty() {
            return Err(AppError::Invalid("Enter the resource's endpoint or name first.".into()));
        }
        let key = key.unwrap_or_default();
        for version in AZURE_DEPLOYMENT_API_VERSIONS {
            let resp = self
                .client
                .get(format!("{root}/openai/deployments?api-version={version}"))
                .header("api-key", key)
                .send()
                .await
                .map_err(|e| AppError::Invalid(format!("Couldn't reach {root}: {}", root_cause(&e))))?;
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
                return Err(AppError::Invalid(format!("Azure didn't accept the key for {root}. Copy KEY 1 from the resource's Keys and Endpoint page.")));
            }
            if !status.is_success() {
                continue;
            }
            let v: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
            let mut models: Vec<ModelOption> = v["data"]
                .as_array()
                .map(|a| {
                    a.iter()
                        .filter(|d| d["status"].as_str().is_none_or(|s| s == "succeeded"))
                        .filter_map(|d| {
                            let id = d["id"].as_str()?.to_string();
                            let model = d["model"].as_str().map(str::to_string);
                            let detail = model.filter(|m| *m != id).map(|m| format!("deployment of {m}"));
                            Some(ModelOption { id, detail })
                        })
                        .collect()
                })
                .unwrap_or_default();
            if !models.is_empty() {
                models.sort_by(|a, b| a.id.cmp(&b.id));
                return Ok(ModelList { models, deployments: true });
            }
        }
        // Fall back to everything the region offers; the user types their deployment name.
        let resp = self
            .client
            .get(format!("{root}/openai/v1/models"))
            .header("api-key", key)
            .send()
            .await
            .map_err(|e| AppError::Invalid(format!("Couldn't reach {root}: {}", root_cause(&e))))?;
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            return Err(AppError::Invalid(error_text(status, &body)));
        }
        let v: Value = serde_json::from_str(&body).map_err(|_| AppError::Invalid("Azure sent an unexpected model list.".into()))?;
        let mut ids: Vec<String> = v["data"].as_array().map(|a| a.iter().filter_map(|m| m["id"].as_str().map(str::to_string)).collect()).unwrap_or_default();
        ids.sort();
        ids.dedup();
        Ok(ModelList { models: ids.into_iter().map(|id| ModelOption { id, detail: None }).collect(), deployments: false })
    }

    async fn list_catalogue(&self, kind: &str, base_url: &str, key: Option<&str>) -> AppResult<Vec<String>> {
        let base = trim_base(base_url);
        let rb = match kind {
            "anthropic" => self
                .client
                .get(format!("{base}/v1/models?limit=100"))
                .header("anthropic-version", ANTHROPIC_VERSION)
                .header("x-api-key", key.unwrap_or_default()),
            "openai" | "compatible" => {
                let rb = self.client.get(format!("{base}/models"));
                match key.filter(|k| !k.is_empty()) {
                    Some(k) => rb.bearer_auth(k),
                    None => rb,
                }
            }
            "gemini" => self.client.get(format!("{base}/v1beta/models?pageSize=200")).header("x-goog-api-key", key.unwrap_or_default()),
            other => return Err(AppError::Invalid(format!("Unknown provider type: {other}"))),
        };
        let resp = rb.send().await.map_err(|e| AppError::Invalid(format!("Couldn't reach the provider: {}", root_cause(&e))))?;
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            return Err(AppError::Invalid(error_text(status, &body)));
        }
        let v: Value = serde_json::from_str(&body).map_err(|_| AppError::Invalid("The provider sent an unexpected model list.".into()))?;
        let mut models: Vec<String> = if kind == "gemini" {
            v["models"]
                .as_array()
                .map(|a| {
                    a.iter()
                        .filter(|m| m["supportedGenerationMethods"].as_array().map(|g| g.iter().any(|x| x == "generateContent")).unwrap_or(true))
                        .filter_map(|m| m["name"].as_str().map(|n| n.trim_start_matches("models/").to_string()))
                        .collect()
                })
                .unwrap_or_default()
        } else {
            v["data"].as_array().map(|a| a.iter().filter_map(|m| m["id"].as_str().map(str::to_string)).collect()).unwrap_or_default()
        };
        models.sort();
        models.dedup();
        Ok(models)
    }
}

/// Position of the end of the first event and the separator length.
fn find_event_end(buf: &[u8]) -> Option<(usize, usize)> {
    let lf = buf.windows(2).position(|w| w == b"\n\n").map(|p| (p, 2));
    let crlf = buf.windows(4).position(|w| w == b"\r\n\r\n").map(|p| (p, 4));
    match (lf, crlf) {
        (Some(a), Some(b)) => Some(if a.0 < b.0 { a } else { b }),
        (a, b) => a.or(b),
    }
}

/// The text in one streamed event, recording why the stream stopped.
fn parse_event(kind: &str, v: &Value, stop: &mut Option<String>) -> AppResult<String> {
    if let Some(err) = v.get("error").filter(|e| !e.is_null()) {
        let msg = err["message"].as_str().or_else(|| err.as_str()).unwrap_or("The provider reported an error");
        return Err(AppError::Invalid(msg.to_string()));
    }
    Ok(match kind {
        "anthropic" => match v["type"].as_str() {
            Some("content_block_delta") if v["delta"]["type"] == "text_delta" => v["delta"]["text"].as_str().unwrap_or("").to_string(),
            Some("message_delta") => {
                if let Some(s) = v["delta"]["stop_reason"].as_str() {
                    *stop = Some(s.to_string());
                }
                String::new()
            }
            _ => String::new(),
        },
        "gemini" => {
            let c = &v["candidates"][0];
            if let Some(r) = c["finishReason"].as_str() {
                *stop = Some(r.to_lowercase());
            }
            if let Some(r) = v["promptFeedback"]["blockReason"].as_str() {
                *stop = Some("refusal".into());
                return Err(AppError::Invalid(format!("Gemini blocked the request ({r}).")));
            }
            c["content"]["parts"].as_array().map(|parts| parts.iter().filter_map(|p| p["text"].as_str()).collect::<String>()).unwrap_or_default()
        }
        _ => {
            let c = &v["choices"][0];
            if let Some(r) = c["finish_reason"].as_str() {
                *stop = Some(r.to_string());
            }
            c["delta"]["content"].as_str().unwrap_or("").to_string()
        }
    })
}

fn root_cause(e: &reqwest::Error) -> String {
    let mut msg = e.to_string();
    let mut src = std::error::Error::source(e);
    while let Some(s) = src {
        msg = s.to_string();
        src = s.source();
    }
    msg
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use tauri::ipc::InvokeResponseBody;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    /// A one-shot HTTP server that records the request and replies with an SSE body.
    async fn serve(body: &'static str) -> (String, tokio::task::JoinHandle<String>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let task = tokio::spawn(async move {
            let (mut s, _) = listener.accept().await.unwrap();
            let mut req = Vec::new();
            let mut buf = [0u8; 8192];
            // Read headers, then the body by content-length.
            loop {
                let n = s.read(&mut buf).await.unwrap();
                req.extend_from_slice(&buf[..n]);
                if let Some(h) = req.windows(4).position(|w| w == b"\r\n\r\n") {
                    let head = String::from_utf8_lossy(&req[..h]).to_lowercase();
                    let len: usize = head.lines().find_map(|l| l.strip_prefix("content-length:")).map(|v| v.trim().parse().unwrap()).unwrap_or(0);
                    while req.len() < h + 4 + len {
                        let n = s.read(&mut buf).await.unwrap();
                        req.extend_from_slice(&buf[..n]);
                    }
                    break;
                }
            }
            let resp = format!("HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ncontent-length: {}\r\n\r\n{}", body.len(), body);
            s.write_all(resp.as_bytes()).await.unwrap();
            String::from_utf8_lossy(&req).to_string()
        });
        (format!("http://{addr}"), task)
    }

    fn sink() -> (Channel<AiEvent>, Arc<Mutex<Vec<String>>>) {
        let got = Arc::new(Mutex::new(vec![]));
        let g = got.clone();
        (
            Channel::new(move |b| {
                if let InvokeResponseBody::Json(s) = b {
                    g.lock().unwrap().push(s);
                }
                Ok(())
            }),
            got,
        )
    }

    fn provider(kind: &str, base: &str, model: &str) -> ProviderSettings {
        ProviderSettings { id: "p".into(), name: "Test".into(), kind: kind.into(), base_url: base.into(), model: model.into(), effort: Some("low".into()) }
    }

    #[test]
    fn azure_root_from_anything() {
        assert_eq!(azure_root("notley-foundry"), "https://notley-foundry.openai.azure.com");
        assert_eq!(azure_root("https://notley-foundry.openai.azure.com/"), "https://notley-foundry.openai.azure.com");
        assert_eq!(azure_root("https://notley-foundry.openai.azure.com/openai/v1"), "https://notley-foundry.openai.azure.com");
        assert_eq!(azure_root("notley-foundry.services.ai.azure.com/api/projects/p"), "https://notley-foundry.services.ai.azure.com");
        assert_eq!(azure_root("http://127.0.0.1:9999/openai/v1/"), "http://127.0.0.1:9999");
    }

    fn msgs() -> Vec<ChatMessage> {
        vec![ChatMessage { role: "user".into(), content: "list files".into() }]
    }

    #[tokio::test]
    async fn azure_stream_and_request_shape() {
        let (base, req) = serve(concat!(
            "data: {\"choices\":[{\"delta\":{\"content\":\"ls\"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\" -la\"},\"finish_reason\":\"stop\"}]}\n\n",
            "data: [DONE]\n\n",
        ))
        .await;
        let ai = AiManager::default();
        let (ch, _) = sink();
        let p = provider("azure", &format!("{base}/openai/v1"), "gpt-5-mini");
        let text = ai.complete(&p, Some(Zeroizing::new("az-key".into())), "sys", &msgs(), 300, "t", &ch).await.unwrap();
        assert_eq!(text, "ls -la");
        let req = req.await.unwrap();
        assert!(req.starts_with("POST /openai/v1/chat/completions"), "{req}");
        assert!(req.contains("api-key: az-key"), "{req}");
        assert!(!req.to_lowercase().contains("authorization:"), "Azure keys go in api-key, not a bearer token");
        assert!(req.contains("\"max_completion_tokens\":300") && !req.contains("\"max_tokens\""), "{req}");
        assert!(req.contains("\"model\":\"gpt-5-mini\""));
    }

    /// Serve canned responses by path, recording the request lines.
    async fn serve_routes(routes: Vec<(&'static str, u16, &'static str)>) -> (String, Arc<Mutex<Vec<String>>>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let seen: Arc<Mutex<Vec<String>>> = Default::default();
        let log = seen.clone();
        tokio::spawn(async move {
            loop {
                let Ok((mut s, _)) = listener.accept().await else { return };
                let mut buf = vec![0u8; 8192];
                let n = s.read(&mut buf).await.unwrap_or(0);
                let head = String::from_utf8_lossy(&buf[..n]).to_string();
                let line = head.lines().next().unwrap_or_default().to_string();
                log.lock().unwrap().push(head.clone());
                let (code, body) = routes
                    .iter()
                    .find(|(prefix, _, _)| line.contains(prefix))
                    .map(|(_, c, b)| (*c, *b))
                    .unwrap_or((404, r#"{"error":{"code":"404","message":"Resource not found"}}"#));
                let resp = format!("HTTP/1.1 {code} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
                let _ = s.write_all(resp.as_bytes()).await;
            }
        });
        (format!("http://{addr}"), seen)
    }

    #[tokio::test]
    async fn azure_lists_deployments_with_the_api_key() {
        let (base, seen) = serve_routes(vec![(
            "/openai/deployments?api-version=2024-10-21",
            200,
            r#"{"data":[{"id":"gpt-5-mini","model":"gpt-5-mini","status":"succeeded"},{"id":"chat","model":"gpt-4.1","status":"succeeded"},{"id":"pending","model":"o4-mini","status":"creating"}]}"#,
        )])
        .await;
        let list = AiManager::default().list_models("azure", &base, Some("az-key")).await.unwrap();
        assert!(list.deployments);
        let ids: Vec<_> = list.models.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, ["chat", "gpt-5-mini"], "only finished deployments, sorted");
        assert_eq!(list.models[0].detail.as_deref(), Some("deployment of gpt-4.1"));
        assert_eq!(list.models[1].detail, None, "no detail when the deployment is named after its model");
        assert!(seen.lock().unwrap()[0].contains("api-key: az-key"));
    }

    #[tokio::test]
    async fn azure_falls_back_to_the_catalogue() {
        let (base, seen) = serve_routes(vec![("/openai/v1/models", 200, r#"{"data":[{"id":"gpt-5-mini"},{"id":"dall-e-3"}]}"#)]).await;
        let list = AiManager::default().list_models("azure", &base, Some("az-key")).await.unwrap();
        assert!(!list.deployments);
        assert_eq!(list.models.len(), 2);
        assert_eq!(seen.lock().unwrap().len(), AZURE_DEPLOYMENT_API_VERSIONS.len() + 1, "tried each deployments version, then the catalogue");
    }

    #[tokio::test]
    async fn azure_reports_a_rejected_key() {
        let (base, _) = serve_routes(vec![("/openai/deployments", 401, r#"{"error":{"code":"401","message":"Access denied"}}"#)]).await;
        let err = AiManager::default().list_models("azure", &base, Some("bad")).await.unwrap_err();
        assert!(err.to_string().contains("didn't accept the key"), "{err}");
    }

    #[tokio::test]
    async fn anthropic_stream_and_request_shape() {
        let (base, req) = serve(concat!(
            "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{}}\n\n",
            "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"```sh\\nls -la\"}}\n\n",
            "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"\\n```\"}}\n\n",
            "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"}}\n\n",
            "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n",
        ))
        .await;
        let ai = AiManager::default();
        let (ch, got) = sink();
        let text = ai
            .complete(&provider("anthropic", &base, "claude-opus-5-5"), Some(Zeroizing::new("sk-test".into())), "sys", &msgs(), 1024, "t", &ch)
            .await
            .unwrap();
        assert_eq!(text, "```sh\nls -la\n```");
        let req = req.await.unwrap();
        assert!(req.starts_with("POST /v1/messages"));
        assert!(req.contains("x-api-key: sk-test"));
        assert!(req.contains("anthropic-version: 2026-10-21"));
        assert!(req.contains("anthropic-beta: server-side-fallback-2026-07-01"));
        assert!(req.contains("\"fallbacks\":\"default\""));
        assert!(req.contains("\"output_config\":{\"effort\":\"low\"}"));
        assert!(got.lock().unwrap().last().unwrap().contains("end_turn"));
    }

    #[tokio::test]
    async fn openai_compatible_stream() {
        let (base, req) = serve(concat!(
            "data: {\"choices\":[{\"delta\":{\"role\":\"assistant\"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\"df \"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\"-h\"},\"finish_reason\":\"stop\"}]}\n\n",
            "data: [DONE]\n\n",
        ))
        .await;
        let ai = AiManager::default();
        let (ch, _) = sink();
        let text = ai.complete(&provider("compatible", &format!("{base}/v1"), "llama3"), None, "sys", &msgs(), 512, "t", &ch).await.unwrap();
        assert_eq!(text, "df -h");
        let req = req.await.unwrap();
        assert!(req.starts_with("POST /v1/chat/completions"));
        assert!(!req.to_lowercase().contains("authorization"), "no key, no auth header");
        assert!(req.contains("\"max_tokens\":512") && req.contains("\"role\":\"system\""));
    }

    #[tokio::test]
    async fn gemini_stream() {
        let (base, req) = serve(concat!(
            "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"uptime\"}],\"role\":\"model\"}}]}\r\n\r\n",
            "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\" -p\"}]},\"finishReason\":\"STOP\"}]}\r\n\r\n",
        ))
        .await;
        let ai = AiManager::default();
        let (ch, _) = sink();
        let text = ai.complete(&provider("gemini", &base, "gemini-test"), Some(Zeroizing::new("g-key".into())), "sys", &msgs(), 256, "t", &ch).await.unwrap();
        assert_eq!(text, "uptime -p");
        let req = req.await.unwrap();
        assert!(req.starts_with("POST /v1beta/models/gemini-test:streamGenerateContent?alt=sse"));
        assert!(req.contains("x-goog-api-key: g-key") && req.contains("systemInstruction"));
    }
}

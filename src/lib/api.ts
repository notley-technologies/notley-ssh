import { Channel, invoke } from "@tauri-apps/api/core"

export type AuthMethod = "ask" | "password" | "key" | "agent"

export type ForwardSpec = {
  id: string
  kind: "local" | "remote" | "dynamic"
  bindAddress: string
  bindPort: number
  destHost: string
  destPort: number
  autoStart: boolean
  label: string
}

export type ForwardStatus = { spec: ForwardSpec; active: boolean; error?: string | null; connections: number }

export type ConnInfo = {
  host: string
  kex: string
  cipher: string
  mac: string
  hostKey: string
  server: string
  postQuantum: boolean
  compression: boolean
}

export type Snippet = { id: string; name: string; command: string; run: boolean }

export type HostRun = { hostId: string; code?: number | null; stdout: string; stderr: string; error?: string | null; millis: number }
export type FleetEvent = { type: "started"; hostId: string } | { type: "finished"; result: HostRun } | { type: "done" }

export type Passkey ={ id: string; name: string; created: number; lastUsed?: number | null }

export type AiKind = "anthropic" | "openai" | "azure" | "gemini" | "compatible"
export type ModelOption = { id: string; detail?: string | null }
/** `deployments`: Azure listed your deployments (otherwise it's the region's whole catalogue). */
export type ModelList = { models: ModelOption[]; deployments: boolean }
export type AiProvider = { id: string; name: string; kind: AiKind; baseUrl: string; model: string; effort?: string | null; hasKey: boolean }
export type AiProviderInput = { id?: string; name: string; kind: AiKind; baseUrl: string; model: string; effort?: string | null; apiKey?: string | null }
export type AiEvent = { type: "delta"; text: string } | { type: "done"; text: string; stop?: string | null }

export type ShellInfo ={ id: string; name: string; program: string; args: string[] }
export type PtyEvent = { type: "exit"; code?: number | null }

export type ConfigHost = {
  alias: string
  hostName: string
  user: string
  port: number
  identityFiles: string[]
  proxyJump?: string | null
  forwards: { kind: "local" | "remote" | "dynamic"; bindAddress: string; bindPort: number; destHost: string; destPort: number }[]
}

export type Host = {
  id: string
  name: string
  group: string
  address: string
  port: number
  username: string
  auth: AuthMethod
  credentialId?: string | null
  keyId?: string | null
  color?: string | null
  notes: string
  created?: number
  lastUsed?: number | null
  jumpHostId?: string | null
  forwards?: ForwardSpec[]
  startup?: string
  production?: boolean
  /** Run the shell in tmux on the server so it survives disconnects. */
  tmux?: boolean
}

export type Credential = {
  id: string
  name: string
  username: string
  hasPassword: boolean
  created: number
}

export type SshKey = {
  id: string
  name: string
  algorithm: string
  publicKey: string
  fingerprint: string
  comment: string
  source: string
  created: number
}

export type FoundKey = {
  path: string
  name: string
  encrypted: boolean
  algorithm: string
  fingerprint: string
}

export type KnownHost = {
  host: string
  port: number
  algorithm: string
  fingerprint: string
  publicKey: string
  added: number
}

export type VaultStatus = { exists: boolean; unlocked: boolean; path: string }

export type SessionEvent =
  | { type: "status"; stage: string; message: string }
  | {
      type: "hostKey"
      host: string
      status: "unknown" | "changed"
      algorithm: string
      fingerprint: string
      previousFingerprint?: string | null
    }
  | { type: "passwordPrompt"; username: string; message: string; attempt: number; canSave: boolean }
  | { type: "usernamePrompt"; message: string }
  | { type: "banner"; text: string }
  | { type: "connected"; username: string; auth: string; via: string[] }
  | { type: "info"; info: ConnInfo }
  | { type: "forwards"; list: ForwardStatus[] }
  | { type: "closed"; reason: string; error: boolean; exitStatus?: number | null }

export type PromptReply =
  | { kind: "hostKey"; accept: boolean; save: boolean }
  | { kind: "password"; password: string | null; save: boolean }
  | { kind: "username"; username: string | null }

export type ExecResult = { stdout: string; stderr: string; code?: number | null }

export type ApiError = { code: string; message: string }

export function errorMessage(e: unknown): string {
  if (e && typeof e === "object" && "message" in e) return String((e as ApiError).message)
  return String(e)
}

export function errorCode(e: unknown): string | undefined {
  if (e && typeof e === "object" && "code" in e) return String((e as ApiError).code)
  return undefined
}

export const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window

export const api = {
  vaultStatus: () => invoke<VaultStatus>("vault_status"),
  vaultCreate: (password: string) => invoke<void>("vault_create", { password }),
  vaultUnlock: (password: string) => invoke<void>("vault_unlock", { password }),
  vaultLock: () => invoke<void>("vault_lock"),
  setLockWithOs: (enabled: boolean) => invoke<void>("set_lock_with_os", { enabled }),
  vaultChangePassword: (current: string, next: string) =>
    invoke<void>("vault_change_password", { current, new: next }),

  hostList: () => invoke<Host[]>("host_list"),
  hostSave: (host: Host) => invoke<Host>("host_save", { host }),
  hostDelete: (id: string) => invoke<void>("host_delete", { id }),

  credentialList: () => invoke<Credential[]>("credential_list"),
  credentialSave: (input: { id?: string; name: string; username: string; password?: string | null }) =>
    invoke<Credential>("credential_save", { input }),
  credentialDelete: (id: string) => invoke<void>("credential_delete", { id }),

  keyList: () => invoke<SshKey[]>("key_list"),
  /** kind "sk-ecdsa" / "sk-ed25519" creates the key on a security key (YubiKey). */
  keyGenerate: (name: string, kind: string, comment: string, requirePin?: boolean) =>
    invoke<SshKey>("key_generate", { name, kind, comment, requirePin }),
  keyImport: (input: { name: string; text?: string; path?: string; passphrase?: string }) =>
    invoke<SshKey>("key_import", { input }),
  keyScan: () => invoke<FoundKey[]>("key_scan"),
  keyRename: (id: string, name: string) => invoke<void>("key_rename", { id, name }),
  keyDelete: (id: string) => invoke<void>("key_delete", { id }),
  /** Needs the master password even while the vault is unlocked. */
  keyExportPrivate: (id: string, path: string, masterPassword: string, passphrase?: string) =>
    invoke<void>("key_export_private", { id, path, passphrase, masterPassword }),
  keyExportPublic: (id: string, path: string) => invoke<void>("key_export_public", { id, path }),

  knownHostList: () => invoke<KnownHost[]>("known_host_list"),
  knownHostDelete: (k: KnownHost) =>
    invoke<void>("known_host_delete", { host: k.host, port: k.port, algorithm: k.algorithm }),

  historyGet: (hostKey: string) => invoke<string[]>("history_get", { hostKey }),
  historyAdd: (hostKey: string, command: string) => invoke<void>("history_add", { hostKey, command }),
  historyClear: (hostKey?: string) => invoke<void>("history_clear", { hostKey }),

  settingsLoad: () => invoke<string | null>("settings_load"),
  settingsSave: (json: string) => invoke<void>("settings_save", { json }),
  readTextFile: (path: string) => invoke<string>("read_text_file", { path }),
  writeTextFile: (path: string, contents: string) => invoke<void>("write_text_file", { path, contents }),

  sshConnect: (
    request: { hostId?: string; address: string; port: number; username: string; cols: number; rows: number },
    onData: (bytes: Uint8Array) => void,
    onEvent: (e: SessionEvent) => void
  ) => {
    const data = new Channel<ArrayBuffer>()
    data.onmessage = (buf) => onData(new Uint8Array(buf))
    const events = new Channel<SessionEvent>()
    events.onmessage = onEvent
    return invoke<string>("ssh_connect", { request, onData: data, onEvent: events })
  },
  sshWrite: (id: string, data: string) => invoke<void>("ssh_write", { id, data }),
  sshResize: (id: string, cols: number, rows: number) => invoke<void>("ssh_resize", { id, cols, rows }),
  sshClose: (id: string) => invoke<void>("ssh_close", { id }),
  sshRespond: (id: string, reply: PromptReply) => invoke<void>("ssh_respond", { id, reply }),
  sshExec: (id: string, command: string) => invoke<ExecResult>("ssh_exec", { id, command }),
  forwardStart: (id: string, spec: ForwardSpec) => invoke<void>("forward_start", { id, spec }),
  forwardStop: (id: string, forwardId: string, remove: boolean) => invoke<void>("forward_stop", { id, forwardId, remove }),
  forwardList: (id: string) => invoke<void>("forward_list", { id }),
  sshConfigScan: () => invoke<ConfigHost[]>("ssh_config_scan"),
  snippetList: () => invoke<Snippet[]>("snippet_list"),
  snippetSave: (snippet: Snippet) => invoke<Snippet>("snippet_save", { snippet }),
  snippetDelete: (id: string) => invoke<void>("snippet_delete", { id }),
  readRemoteText: (id: string, path: string) => invoke<string>("sftp_read_text", { id, path }),
  writeRemoteText: (id: string, path: string, content: string) => invoke<void>("sftp_write_text", { id, path, content }),
  localShells: () => invoke<ShellInfo[]>("local_shells"),
  ptySpawn: (shell: string, cols: number, rows: number, onData: (bytes: Uint8Array) => void, onEvent: (e: PtyEvent) => void) => {
    const data = new Channel<ArrayBuffer>()
    data.onmessage = (buf) => onData(new Uint8Array(buf))
    const events = new Channel<PtyEvent>()
    events.onmessage = onEvent
    return invoke<string>("pty_spawn", { shell, cols, rows, onData: data, onEvent: events })
  },
  ptyWrite: (id: string, data: string) => invoke<void>("pty_write", { id, data }),
  ptyResize: (id: string, cols: number, rows: number) => invoke<void>("pty_resize", { id, cols, rows }),
  ptyClose: (id: string) => invoke<void>("pty_close", { id }),
  logAppend: (path: string, text: string) => invoke<void>("log_append", { path, text }),
  hostPing: (address: string, port: number) => invoke<number | null>("host_ping", { address, port }),
  vaultBackup: (path: string) => invoke<void>("vault_backup", { path }),
  vaultRestore: (path: string, password: string) => invoke<void>("vault_restore", { path, password }),
  workspaceSave: (json: string) => invoke<void>("workspace_save", { json }),
  workspaceLoad: () => invoke<string | null>("workspace_load"),
  aiProviderList: () => invoke<AiProvider[]>("ai_provider_list"),
  aiProviderSave: (input: AiProviderInput) => invoke<AiProvider>("ai_provider_save", { input }),
  aiProviderDelete: (id: string) => invoke<void>("ai_provider_delete", { id }),
  aiModels: (kind: AiKind, baseUrl: string, apiKey?: string, providerId?: string) =>
    invoke<ModelList>("ai_models", { kind, baseUrl, apiKey: apiKey || null, providerId: providerId || null }),
  aiComplete: (
    providerId: string,
    system: string,
    messages: { role: "user" | "assistant"; content: string }[],
    maxTokens: number,
    token: string,
    onEvent: (e: AiEvent) => void
  ) => {
    const ch = new Channel<AiEvent>()
    ch.onmessage = onEvent
    return invoke<string>("ai_complete", { providerId, system, messages, maxTokens, token, onEvent: ch })
  },
  aiCancel: (token: string) => invoke<void>("ai_cancel", { token }),
  fleetRun: (hostIds: string[], command: string, runId: string, timeoutSecs: number, onEvent: (e: FleetEvent) => void) => {
    const ch = new Channel<FleetEvent>()
    ch.onmessage = onEvent
    return invoke<void>("fleet_run", { hostIds, command, runId, timeoutSecs, onEvent: ch })
  },
  fleetCancel: (runId: string) => invoke<void>("fleet_cancel", { runId }),
  historyAll: () => invoke<[string, string[]][]>("history_all"),
  passkeyStatus: () => invoke<{ supported: boolean; enrolled: number }>("passkey_status"),
  passkeyList: () => invoke<Passkey[]>("passkey_list"),
  passkeyAdd: (name: string) => invoke<Passkey>("passkey_add", { name }),
  passkeyUnlock: () => invoke<void>("passkey_unlock"),
  passkeyRemove: (id: string) => invoke<void>("passkey_remove", { id }),
}

/** Parse "user@host:port" (port and user optional). */
export function parseTarget(input: string): { username: string; address: string; port: number } | null {
  let s = input.trim()
  if (!s) return null
  s = s.replace(/^ssh\s+/, "")
  let port = 22
  const pFlag = s.match(/\s-p\s*(\d+)/)
  if (pFlag) {
    port = Number(pFlag[1])
    s = s.replace(pFlag[0], "").trim()
  }
  let username = ""
  const at = s.lastIndexOf("@")
  if (at > 0) {
    username = s.slice(0, at)
    s = s.slice(at + 1)
  }
  // [ipv6]:port, host:port
  const v6 = s.match(/^\[([^\]]+)\](?::(\d+))?$/)
  if (v6) return { username, address: v6[1], port: v6[2] ? Number(v6[2]) : port }
  const parts = s.split(":")
  if (parts.length === 2 && /^\d+$/.test(parts[1])) return { username, address: parts[0], port: Number(parts[1]) }
  if (!/^[\w.-]+$/.test(s) && !s.includes(":")) return null
  return { username, address: s, port }
}

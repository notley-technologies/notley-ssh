import { create } from "zustand"
import { api, errorMessage, type AiKind, type AiProvider } from "./api"
import { getSession, useSessions } from "./session"
import { useSettings } from "./settings"

export type Preset = { id: string; label: string; kind: AiKind; baseUrl: string; model: string; needsKey: boolean; effort?: string; hint?: string }

/** Starting points for the provider form. Models load from the provider. */
export const PRESETS: Preset[] = [
  { id: "anthropic", label: "Anthropic (Claude)", kind: "anthropic", baseUrl: "https://api.anthropic.com", model: "claude-opus-5-5", needsKey: true, effort: "low" },
  { id: "openai", label: "OpenAI", kind: "openai", baseUrl: "https://api.openai.com/v1", model: "", needsKey: true },
  {
    id: "azure",
    label: "Azure AI Foundry",
    kind: "azure",
    baseUrl: "",
    model: "",
    needsKey: true,
    hint: "Azure OpenAI models you've deployed in Foundry or the Azure portal: GPT-5, GPT-4.1, o-series and more.",
  },
  { id: "gemini", label: "Google Gemini", kind: "gemini", baseUrl: "https://generativelanguage.googleapis.com", model: "", needsKey: true },
  { id: "ollama", label: "Ollama (local)", kind: "compatible", baseUrl: "http://localhost:11434/v1", model: "", needsKey: false, hint: "Runs on this computer; nothing leaves it." },
  { id: "lmstudio", label: "LM Studio (local)", kind: "compatible", baseUrl: "http://localhost:1234/v1", model: "", needsKey: false, hint: "Runs on this computer; nothing leaves it." },
  { id: "openrouter", label: "OpenRouter", kind: "compatible", baseUrl: "https://openrouter.ai/api/v1", model: "", needsKey: true },
  { id: "groq", label: "Groq", kind: "compatible", baseUrl: "https://api.groq.com/openai/v1", model: "", needsKey: true },
  { id: "mistral", label: "Mistral", kind: "compatible", baseUrl: "https://api.mistral.ai/v1", model: "", needsKey: true },
  { id: "custom", label: "Other OpenAI-compatible", kind: "compatible", baseUrl: "http://localhost:8000/v1", model: "", needsKey: false, hint: "vLLM, llama.cpp server, LocalAI, Azure-style gateways…" },
]

export const KIND_LABEL: Record<AiKind, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  azure: "Azure AI Foundry",
  gemini: "Gemini",
  compatible: "OpenAI-compatible",
}

export const useAiProviders = create<{ list: AiProvider[]; loaded: boolean; load: () => Promise<void> }>((set) => ({
  list: [],
  loaded: false,
  async load() {
    try {
      set({ list: await api.aiProviderList(), loaded: true })
    } catch {
      set({ loaded: true })
    }
  },
}))

export function activeProvider(): AiProvider | undefined {
  const { list } = useAiProviders.getState()
  const id = useSettings.getState().aiProviderId
  return list.find((p) => p.id === id) ?? list[0]
}

// ---------- prompts ----------

const COMMAND_SYSTEM = `You help someone at a terminal. Turn their request into one shell command for the environment described.

Reply with exactly one fenced code block containing the command, then at most two short sentences on what it does and anything to watch out for. Prefer a single line; join steps with && or pipes. Use only tools that normally exist on that system. If you need a value the user didn't give (a file name, a host), use a placeholder like <file>. If the request is unclear or would destroy data, say so briefly; you may still offer the safest command that matches.`

const EXPLAIN_SYSTEM = `You help someone at a terminal understand what just happened.

Explain in at most four short sentences, in plain language, what went wrong (or what the output means). If there's a fix, end with exactly one fenced code block containing the corrected command. Don't repeat the output back.`

const ASK_SYSTEM = `You help someone at a terminal. Answer briefly and concretely for the environment described. When a command helps, put it in a fenced code block.`

export type AiMode = "command" | "explain" | "ask"

/** What we know about the environment, so the model picks the right tools. */
async function environment(sessionId: string): Promise<string> {
  const s = getSession(sessionId)
  if (!s) return ""
  const meta = useSessions.getState().meta[sessionId]
  const lines: string[] = []
  if (s.isLocal) {
    lines.push(`Local shell: ${s.target.name} on ${navigator.userAgent.includes("Windows") ? "Windows" : navigator.userAgent.includes("Mac") ? "macOS" : "Linux"}`)
  } else {
    const os = await remoteOs(sessionId)
    lines.push(`Remote server over SSH${os ? `: ${os}` : ""}`)
    if (meta?.info?.server) lines.push(`SSH server: ${meta.info.server}`)
  }
  if (meta?.cwd) lines.push(`Current folder: ${meta.cwd}`)
  return lines.join("\n")
}

const osCache = new Map<string, string>()
async function remoteOs(sessionId: string): Promise<string> {
  const s = getSession(sessionId)
  if (!s?.backendId) return ""
  const key = s.hostKey
  if (osCache.has(key)) return osCache.get(key)!
  try {
    const r = await api.sshExec(s.backendId, `sh -c 'uname -srm; . /etc/os-release 2>/dev/null && echo "$PRETTY_NAME"; echo "shell: $SHELL"'`)
    const os = r.stdout.trim().split("\n").filter(Boolean).join("; ")
    osCache.set(key, os)
    return os
  } catch {
    return ""
  }
}

/** First fenced code block, or a single-line answer that looks like a command. */
export function extractCommand(text: string): string | null {
  const m = text.match(/```[\w-]*\n([\s\S]*?)```/)
  if (m) return m[1].replace(/\n+$/, "").trim() || null
  const open = text.match(/```[\w-]*\n([\s\S]*)$/)
  if (open) return open[1].trim() || null
  return null
}

const DANGER = [
  /\brm\s+(-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r|-r\s+-f|-f\s+-r|--recursive\s+--force)\b/i,
  /\bmkfs(\.\w+)?\b/i,
  /\bdd\b[^|]*\bof=\/dev\//i,
  />\s*\/dev\/(sd|nvme|hd|vd)/i,
  /\b(shutdown|reboot|poweroff|halt|init\s+0)\b/i,
  /\bchmod\s+-R\s+0?777\s+\//i,
  /:\(\)\s*\{\s*:\|:&\s*\}/,
  /--no-preserve-root/i,
  /\b(wipefs|fdisk|parted|sgdisk)\b/i,
  /\bDROP\s+(TABLE|DATABASE|SCHEMA)\b/i,
  /\bgit\s+(push\s+.*--force|reset\s+--hard|clean\s+-[a-z]*f)/i,
  /\b(kubectl|helm)\s+delete\b/i,
  /\bdocker\s+(system\s+prune|rm\s+-f|volume\s+rm)/i,
  /\bcurl\b[^|]*\|\s*(sudo\s+)?(ba|z)?sh\b/i,
]

/** Commands that delete, wipe, reboot or run downloaded scripts get a warning. */
export function isRisky(cmd: string) {
  return DANGER.some((r) => r.test(cmd))
}

// ---------- the per-session assistant panel ----------

export type AiState = {
  open: boolean
  mode: AiMode
  input: string
  status: "idle" | "running" | "done" | "error"
  text: string
  error?: string
  token?: string
  provider?: string
  /** What was sent, shown so nothing is a surprise. */
  sent?: string
}

export const useAi = create<{ bySession: Record<string, AiState> }>(() => ({ bySession: {} }))

const blank: AiState = { open: false, mode: "command", input: "", status: "idle", text: "" }

export function aiState(sessionId: string): AiState {
  return useAi.getState().bySession[sessionId] ?? blank
}

function patch(sessionId: string, p: Partial<AiState>) {
  useAi.setState((s) => ({ bySession: { ...s.bySession, [sessionId]: { ...(s.bySession[sessionId] ?? blank), ...p } } }))
}

export function openAi(sessionId: string, mode: AiMode = "command", input = "") {
  patch(sessionId, { ...blank, open: true, mode, input })
}

export function closeAi(sessionId: string) {
  const st = aiState(sessionId)
  if (st.token && st.status === "running") api.aiCancel(st.token).catch(() => {})
  patch(sessionId, { open: false })
  getSession(sessionId)?.focus()
}

/** Ctrl+I: use what's typed at the prompt as the request, or open an empty box. */
export function aiFromPrompt(sessionId: string) {
  const s = getSession(sessionId)
  const line = s?.currentLine().trim() ?? ""
  openAi(sessionId, "command", line)
  if (line) runAi(sessionId)
}

export function explainLast(sessionId: string) {
  openAi(sessionId, "explain")
  runAi(sessionId)
}

export async function runAi(sessionId: string) {
  const provider = activeProvider()
  if (!provider) {
    patch(sessionId, { status: "error", error: "Add an AI provider in Settings first." })
    return
  }
  const st = aiState(sessionId)
  const s = getSession(sessionId)
  const env = useSettings.getState().aiIncludeEnvironment ? await environment(sessionId) : ""
  let system = st.mode === "explain" ? EXPLAIN_SYSTEM : st.mode === "ask" ? ASK_SYSTEM : COMMAND_SYSTEM
  if (env) system += `\n\nEnvironment:\n${env}`
  let user = st.input.trim()
  if (st.mode === "explain") {
    const last = s?.lastCommandOutput()
    if (!last) {
      patch(sessionId, { status: "error", error: "Run a command first, then ask about it." })
      return
    }
    user = `Command:\n${last.command}\n\nOutput (last lines):\n${last.output.slice(-4000)}${st.input.trim() ? `\n\nQuestion: ${st.input.trim()}` : ""}`
  }
  if (!user) return
  const token = crypto.randomUUID()
  patch(sessionId, { status: "running", text: "", error: undefined, token, provider: `${provider.name} · ${provider.model}`, sent: (env ? `${env}\n\n` : "") + user })
  try {
    await api.aiComplete(provider.id, system, [{ role: "user", content: user }], st.mode === "command" ? 1024 : 2048, token, (e) => {
      if (aiState(sessionId).token !== token) return
      if (e.type === "delta") patch(sessionId, { text: aiState(sessionId).text + e.text })
      else patch(sessionId, { status: "done", text: e.text || aiState(sessionId).text })
    })
    if (aiState(sessionId).status === "running") patch(sessionId, { status: "done" })
  } catch (e) {
    if (aiState(sessionId).token === token) patch(sessionId, { status: "error", error: errorMessage(e) })
  }
}

export function setAiInput(sessionId: string, input: string) {
  patch(sessionId, { input })
}

export function setAiMode(sessionId: string, mode: AiMode) {
  patch(sessionId, { mode, text: "", status: "idle", error: undefined })
}

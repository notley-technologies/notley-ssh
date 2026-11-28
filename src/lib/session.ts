import { ClipboardAddon } from "@xterm/addon-clipboard"
import { FitAddon } from "@xterm/addon-fit"
import { ImageAddon } from "@xterm/addon-image"
import { SearchAddon } from "@xterm/addon-search"
import { Unicode11Addon } from "@xterm/addon-unicode11"
import { WebLinksAddon } from "@xterm/addon-web-links"
import { WebglAddon } from "@xterm/addon-webgl"
import { Terminal, type IMarker } from "@xterm/xterm"
import { create } from "zustand"
import {
  complete,
  explain,
  fixFromOutput,
  fixLine,
  ghost,
  type Completion,
  type Fix,
  type Part,
  type RemoteContext,
} from "@/assist/engine"
import { parseMan } from "@/assist/man"
import type { CommandSpec } from "@/assist/types"
import { api, errorMessage, type ConnInfo, type ForwardStatus, type PromptReply, type SessionEvent } from "./api"
import { useApp } from "./store"
import { Highlighter } from "./highlight"
import { formatDuration, notify } from "./notify"
import { SessionLog, toPlainText } from "./session-log"
import { CastRecorder } from "./cast"
import { copyText, pasteText } from "./clipboard"
import { ensureFontLoaded, fontFamily } from "./fonts"
import { CD_FAILED, cdTarget, cwdFromPrompt, expandHome } from "./cwd"
import { useSettings, type Settings } from "./settings"
import { toXtermTheme } from "./themes"
import { pathLinkProvider } from "./path-links"
import { PortDetector, type PortOffer } from "./ports"

export type SessionStatus = "idle" | "connecting" | "authenticating" | "opening" | "connected" | "closed" | "error"

export type Target = {
  /** "local" runs a shell on this computer instead of SSH. */
  kind?: "ssh" | "local"
  /** Local shell id (see local_shells). */
  shell?: string
  hostId?: string
  name: string
  address: string
  port: number
  username: string
  color?: string | null
  /** Production hosts are marked red; pastes, snippets and broadcast to them ask first. */
  production?: boolean
  /** The tmux session this terminal lives in on the server, when the host keeps sessions running. */
  tmux?: string
}

export type SessionMeta = {
  id: string
  target: Target
  status: SessionStatus
  message: string
  prompt: Extract<SessionEvent, { type: "hostKey" | "passwordPrompt" | "usernamePrompt" }> | null
  pendingPaste: string | null
  /** True when pendingPaste should be sent as typed keys (snippets), not pasted. */
  pendingRaw?: boolean
  remoteTitle: string
  connectedAt?: number
  user?: string
  /** The shell's working directory, as best we can tell (may start with ~). */
  cwd: string | null
  /** How cwd was learned: exact (OSC 7), prompt, or cd (parsed commands). */
  cwdSource: "osc7" | "prompt" | "cd" | null
  /** Negotiated algorithms for the target host. */
  info: ConnInfo | null
  forwards: ForwardStatus[]
  /** Jump hosts the session went through. */
  via: string[]
  /** Where output is being recorded, if anywhere. */
  logPath: string | null
  /** Where an asciinema recording is being written, if anywhere. */
  castPath: string | null
  /** Alert when output matches. */
  watch: { pattern: string; regex: boolean; once: boolean } | null
  /** When the last alert fired (ms), so the pane can flash. */
  alertAt?: number
  /** Seconds until an automatic reconnect, while one is pending. */
  reconnectIn: number | null
  /** A web server the output mentioned, offered for forwarding. */
  portOffer: PortOffer | null
}

export type AssistSnapshot = {
  active: boolean
  line: string
  cursor: number
  parts: Part[]
  fix: Fix | null
  outputFix: (Fix & { from: string }) | null
  ghost: string
  ghostPos: { x: number; y: number; h: number } | null
  menu: Completion[] | null
  menuIndex: number
  menuPos: { x: number; y: number; h: number } | null
  loadingMan: boolean
}

const EMPTY_ASSIST: AssistSnapshot = {
  active: false,
  line: "",
  cursor: 0,
  parts: [],
  fix: null,
  outputFix: null,
  ghost: "",
  ghostPos: null,
  menu: null,
  menuIndex: 0,
  menuPos: null,
  loadingMan: false,
}

type SessionsStore = {
  meta: Record<string, SessionMeta>
  assist: Record<string, AssistSnapshot>
  patch: (id: string, p: Partial<SessionMeta>) => void
  setAssist: (id: string, a: Partial<AssistSnapshot>) => void
  remove: (id: string) => void
}

export const useSessions = create<SessionsStore>((set) => ({
  meta: {},
  assist: {},
  patch: (id, p) => set((s) => (s.meta[id] ? { meta: { ...s.meta, [id]: { ...s.meta[id], ...p } } } : {})),
  setAssist: (id, a) => set((s) => ({ assist: { ...s.assist, [id]: { ...(s.assist[id] ?? EMPTY_ASSIST), ...a } } })),
  remove: (id) =>
    set((s) => {
      const meta = { ...s.meta }
      const assist = { ...s.assist }
      delete meta[id]
      delete assist[id]
      return { meta, assist }
    }),
}))

const registry = new Map<string, TermSession>()
const remoteCache = new Map<string, RemoteContext>()
const historyCache = new Map<string, string[]>()

export function getSession(id: string | null | undefined) {
  return id ? registry.get(id) : undefined
}

export function allSessions() {
  return [...registry.values()]
}

export function createSession(target: Target): string {
  const s = new TermSession(target)
  registry.set(s.id, s)
  return s.id
}

export function disposeSession(id: string | null | undefined) {
  if (!id) return
  registry.get(id)?.dispose()
  registry.delete(id)
  useSessions.getState().remove(id)
}

const DIM = "\x1b[2m"
const RESET = "\x1b[0m"
const PROMPT_RE = /^(.{0,200}?[$#%>❯»λ➜]) /

function termOptions(s: Settings) {
  return {
    fontFamily: fontFamily(s.fontId, s.customFont),
    fontSize: s.fontSize,
    lineHeight: s.lineHeight,
    letterSpacing: s.letterSpacing,
    fontWeight: s.fontWeight as 400,
    fontWeightBold: s.fontWeightBold as 700,
    cursorStyle: s.cursorStyle,
    cursorBlink: s.cursorBlink,
    scrollback: s.scrollback,
    // Nudges text color when it would be hard to read on its background (e.g. ls's blue-on-green
    // for world-writable folders). 4.5:1 is the WCAG AA contrast for body text.
    minimumContrastRatio: s.readableColors ? 4.5 : 1,
    theme: toXtermTheme(useSettings.getState().theme().term),
  }
}

export class TermSession {
  readonly id = crypto.randomUUID()
  readonly term: Terminal
  readonly el: HTMLDivElement
  readonly fitAddon = new FitAddon()
  readonly search = new SearchAddon()
  target: Target
  backendId: string | null = null
  private opened = false
  private webgl: WebglAddon | null = null
  private resizeTimer: number | undefined
  private assistTimer: number | undefined
  private quietTimer: number | undefined
  private remote: RemoteContext | null = null
  private history: string[] = []
  /** Where the user's input starts on the current line (just after the prompt). */
  private inputStart: { row: number; col: number } | null = null
  private typing = false
  private lastCommand: { text: string; marker: IMarker } | null = null
  private manInFlight = new Set<string>()
  private dirState: { cwd: string; prev: string | null; stack: string[] } = { cwd: "~", prev: null, stack: [] }
  private pendingCd: { cwd: string; prev: string | null; stack: string[] } | null | undefined = undefined
  private osc7 = false
  private commandStartedAt = 0
  readonly highlighter: Highlighter
  /** The remote home folder, once SFTP has told us. */
  home: string | null = null
  private disposed = false

  constructor(target: Target) {
    this.target = target
    const s = useSettings.getState()
    this.term = new Terminal({
      ...termOptions(s),
      allowProposedApi: true,
      allowTransparency: false,
      drawBoldTextInBrightColors: false,
      macOptionIsMeta: true,
      rightClickSelectsWord: false,
      smoothScrollDuration: 0,
      overviewRuler: { width: 8 },
    })
    this.highlighter = new Highlighter(this.term)
    this.highlighter.enabled = s.highlightKeywords
    this.el = document.createElement("div")
    this.el.className = "term-host"
    this.term.loadAddon(this.fitAddon)
    this.term.loadAddon(this.search)
    // OSC 52: remote apps (tmux, vim) may copy to the local clipboard, never read it.
    this.term.loadAddon(new ClipboardAddon(undefined, { readText: async () => "", writeText: async (_sel, text) => copyText(text) }))
    // Inline images (sixel and the iTerm protocol): imgcat, chafa, matplotlib...
    this.term.loadAddon(new ImageAddon({ sixelSupport: true, iipSupport: true, storageLimit: 64 }))
    this.term.loadAddon(new Unicode11Addon())
    this.term.unicode.activeVersion = "11"
    this.term.loadAddon(
      new WebLinksAddon((e, uri) => {
        if (e.ctrlKey || e.metaKey) import("@tauri-apps/plugin-opener").then((m) => m.openUrl(uri)).catch(() => {})
      })
    )
    // Ctrl+click a file or folder name: files open in the editor, folders in the file browser.
    this.term.registerLinkProvider(
      pathLinkProvider(
        this.term,
        (path) => import("./sftp").then((m) => m.openFromShell(this.id, path)),
        () => !this.isLocal && this.meta?.status === "connected" && this.term.buffer.active.type === "normal"
      )
    )

    useSessions.setState((st) => ({
      meta: {
        ...st.meta,
        [this.id]: {
          id: this.id,
          target,
          status: "idle",
          message: "",
          prompt: null,
          pendingPaste: null,
          remoteTitle: "",
          cwd: null,
          cwdSource: null,
          info: null,
          forwards: [],
          via: [],
          logPath: null,
          castPath: null,
          watch: null,
          reconnectIn: null,
          portOffer: null,
        },
      },
      assist: { ...st.assist, [this.id]: EMPTY_ASSIST },
    }))

    this.term.onData((d) => this.onUserData(d))
    this.term.onBinary((d) => this.send(d))
    this.term.onResize(({ cols, rows }) => {
      this.cast?.resize(cols, rows)
      window.clearTimeout(this.resizeTimer)
      this.resizeTimer = window.setTimeout(() => {
        if (!this.backendId) return
        if (this.isLocal) api.ptyResize(this.backendId, cols, rows).catch(() => {})
        else api.sshResize(this.backendId, cols, rows).catch(() => {})
      }, 60)
    })
    this.term.onTitleChange((t) => this.patch({ remoteTitle: t }))
    this.term.onWriteParsed(() => this.onOutput())
    this.term.onSelectionChange(() => {
      if (useSettings.getState().copyOnSelect && this.term.hasSelection()) copyText(this.term.getSelection())
    })
    this.term.attachCustomKeyEventHandler((e) => this.onKey(e))
    // OSC 7: shells that report their directory (file://host/path).
    this.term.parser.registerOscHandler(7, (data) => {
      const m = data.match(/^file:\/\/[^/]*(\/.*)$/)
      if (m) {
        this.osc7 = true
        try {
          this.setCwd(decodeURIComponent(m[1]), "osc7")
        } catch {
          this.setCwd(m[1], "osc7")
        }
      }
      return true
    })
  }

  private setCwd(path: string, source: SessionMeta["cwdSource"]) {
    const cwd = expandHome(path, this.home)
    if (this.dirState.cwd !== cwd) this.dirState = { ...this.dirState, prev: this.dirState.cwd, cwd }
    if (this.meta?.cwd !== cwd || this.meta?.cwdSource !== source) this.patch({ cwd, cwdSource: source })
  }

  /** Read the prompt on the cursor line for a directory. */
  private cwdFromScreen(): boolean {
    const b = this.term.buffer.active
    if (b.type === "alternate" || this.osc7) return false
    const line = b.getLine(b.baseY + b.cursorY)?.translateToString(false).slice(0, b.cursorX) ?? ""
    const p = cwdFromPrompt(line)
    if (!p) return false
    this.setCwd(p, "prompt")
    return true
  }

  get meta(): SessionMeta {
    return useSessions.getState().meta[this.id]
  }

  get assist(): AssistSnapshot {
    return useSessions.getState().assist[this.id] ?? EMPTY_ASSIST
  }

  get isLocal() {
    return this.target.kind === "local"
  }

  get hostKey() {
    if (this.isLocal) return `local:${this.target.shell}`
    return this.target.hostId ?? `${this.target.username}@${this.target.address}:${this.target.port}`
  }

  private patch(p: Partial<SessionMeta>) {
    useSessions.getState().patch(this.id, p)
  }

  private setAssist(a: Partial<AssistSnapshot>) {
    useSessions.getState().setAssist(this.id, a)
  }

  // ---------- DOM ----------

  attach(container: HTMLElement) {
    if (this.el.parentElement !== container) container.appendChild(this.el)
    if (!this.opened) {
      this.opened = true
      this.term.open(this.el)
      this.loadRenderer()
      this.wireDomEvents()
    }
    this.fit()
  }

  private loadRenderer() {
    if (!useSettings.getState().webgl || this.webgl) return
    try {
      const gl = new WebglAddon()
      gl.onContextLoss(() => {
        gl.dispose()
        this.webgl = null
      })
      this.term.loadAddon(gl)
      this.webgl = gl
    } catch {
      this.webgl = null
    }
  }

  private wireDomEvents() {
    // Multi-line paste guard and right-click paste.
    this.el.addEventListener(
      "paste",
      (e) => {
        const text = e.clipboardData?.getData("text/plain") ?? ""
        e.preventDefault()
        e.stopImmediatePropagation()
        this.paste(text)
      },
      true
    )
    this.el.addEventListener("contextmenu", (e) => {
      if (!useSettings.getState().rightClickPaste) return
      e.preventDefault()
      if (this.term.hasSelection()) {
        copyText(this.term.getSelection())
        this.term.clearSelection()
      } else {
        pasteText().then((t) => this.paste(t))
      }
    })
  }

  fit() {
    if (!this.opened || !this.el.isConnected) return
    if (this.el.clientWidth < 20 || this.el.clientHeight < 20) return
    try {
      this.fitAddon.fit()
    } catch {
      /* not visible */
    }
  }

  focus() {
    this.term.focus()
  }

  async applySettings(s: Settings) {
    const opts = termOptions(s)
    await ensureFontLoaded(opts.fontFamily, opts.fontSize)
    if (this.disposed) return
    Object.assign(this.term.options, opts)
    if (s.webgl && !this.webgl && this.opened) this.loadRenderer()
    if (!s.webgl && this.webgl) {
      this.webgl.dispose()
      this.webgl = null
    }
    // Glyph atlas must be rebuilt after font changes.
    this.webgl?.clearTextureAtlas()
    this.fit()
  }

  // ---------- connection ----------

  async connect() {
    this.cancelReconnect()
    this.userClosed = false
    if (this.backendId) {
      if (this.isLocal) api.ptyClose(this.backendId).catch(() => {})
      else api.sshClose(this.backendId).catch(() => {})
      this.backendId = null
    }
    if (this.isLocal) return this.startLocal()
    this.patch({ status: "connecting", message: "", prompt: null })
    const { address, port, username, hostId } = this.target
    this.term.write(`${DIM}Connecting to ${username ? username + "@" : ""}${address}:${port}…${RESET}\r\n`)
    try {
      this.backendId = await api.sshConnect(
        { hostId, address, port, username, cols: this.term.cols, rows: this.term.rows },
        (bytes) => this.onBytes(bytes),
        (ev) => this.onEvent(ev)
      )
    } catch (e) {
      this.patch({ status: "error", message: errorMessage(e) })
      this.term.write(`\x1b[31m${errorMessage(e)}${RESET}\r\n`)
    }
  }

  private async startLocal() {
    this.patch({ status: "connecting", message: "" })
    try {
      this.backendId = await api.ptySpawn(
        this.target.shell ?? "",
        this.term.cols,
        this.term.rows,
        (bytes) => this.onBytes(bytes),
        (ev) => {
          this.backendId = null
          this.patch({ status: "closed", message: `Exited${ev.code != null ? ` with code ${ev.code}` : ""}` })
          this.term.write(`\r\n${DIM}The shell exited${ev.code ? ` (code ${ev.code})` : ""}. Press Enter to start a new one.${RESET}\r\n`)
          this.setAssist(EMPTY_ASSIST)
        }
      )
      this.patch({ status: "connected", connectedAt: Date.now(), message: "" })
      this.focus()
      this.loadHistory()
    } catch (e) {
      this.patch({ status: "error", message: errorMessage(e) })
      this.term.write(`\x1b[31m${errorMessage(e)}${RESET}\r\n`)
    }
  }

  /** Terminal output from SSH or a local shell. */
  private onBytes(bytes: Uint8Array) {
    this.term.write(bytes)
    if (this.log) this.log.push(bytes)
    if (this.cast) this.cast.output(bytes)
    if (this.meta?.watch) this.checkWatch(bytes)
    if (!this.isLocal) this.ports.push(bytes)
  }

  // ---------- detected web servers ----------

  private ports = new PortDetector((offer) => {
    // Already forwarded? Nothing to offer.
    if (this.meta?.forwards.some((f) => f.active && f.spec.kind === "local" && f.spec.destPort === offer.port)) return
    this.patch({ portOffer: offer })
  })

  dismissPortOffer() {
    this.patch({ portOffer: null })
  }

  /** Forward a server port to this computer (the same port number if it's free) and open it. */
  async forwardAndOpen(offer: PortOffer) {
    if (!this.backendId) return
    this.patch({ portOffer: null })
    const { localUrl } = await import("./ports")
    const { openUrl } = await import("@tauri-apps/plugin-opener")
    const existing = this.meta?.forwards.find((f) => f.active && f.spec.kind === "local" && f.spec.destPort === offer.port)
    if (existing) return openUrl(localUrl(offer, existing.spec.bindPort))
    let lastError = ""
    for (let i = 0; i < 20; i++) {
      const local = offer.port + i
      if (local > 65535) break
      try {
        await api.forwardStart(this.backendId, {
          id: crypto.randomUUID(),
          kind: "local",
          bindAddress: "127.0.0.1",
          bindPort: local,
          destHost: "localhost",
          destPort: offer.port,
          autoStart: false,
          label: `Port ${offer.port} (found in output)`,
        })
        await openUrl(localUrl(offer, local))
        return local
      } catch (e) {
        lastError = errorMessage(e)
        if (!/listen/i.test(lastError)) break
      }
    }
    throw new Error(lastError || "Couldn't forward the port.")
  }

  // ---------- auto-reconnect ----------

  private reconnectTimer: number | undefined
  private reconnectAttempt = 0
  private userClosed = false

  private scheduleReconnect() {
    const delays = [2, 5, 10, 20, 30]
    if (this.reconnectAttempt >= delays.length) {
      this.term.write(`${DIM}Gave up reconnecting. Press Enter to try again.${RESET}\r\n`)
      this.patch({ reconnectIn: null })
      return
    }
    let left = delays[this.reconnectAttempt++]
    this.term.write(`${DIM}Reconnecting in ${left}s. Press Enter to reconnect now, or Esc to stay disconnected.${RESET}\r\n`)
    this.patch({ reconnectIn: left })
    const tick = () => {
      left--
      if (left <= 0) {
        this.patch({ reconnectIn: null })
        const attempt = this.reconnectAttempt
        this.connect().then(() => {
          this.reconnectAttempt = attempt
        })
        return
      }
      this.patch({ reconnectIn: left })
      this.reconnectTimer = window.setTimeout(tick, 1000)
    }
    this.reconnectTimer = window.setTimeout(tick, 1000)
  }

  cancelReconnect() {
    window.clearTimeout(this.reconnectTimer)
    this.reconnectTimer = undefined
    if (this.meta?.reconnectIn != null) this.patch({ reconnectIn: null })
  }

  // ---------- session log ----------

  private log: SessionLog | null = null

  startLog(path: string) {
    this.stopLog()
    this.log = new SessionLog(path)
    this.patch({ logPath: path })
    this.log.writeHeader(`${this.target.name} (${this.isLocal ? "local" : `${this.target.username}@${this.target.address}:${this.target.port}`})`)
  }

  private cast: CastRecorder | null = null

  startRecording(path: string) {
    this.stopRecording()
    this.cast = new CastRecorder(path, this.term.cols, this.term.rows, this.target.name)
    this.patch({ castPath: path })
  }

  stopRecording(): string | null {
    const path = this.meta?.castPath ?? null
    this.cast?.close()
    this.cast = null
    if (path) this.patch({ castPath: null })
    return path
  }

  private watchDecoder = new TextDecoder()
  private watchTail = ""
  private watchLast = 0

  setWatch(w: SessionMeta["watch"]) {
    this.watchTail = ""
    this.patch({ watch: w })
  }

  /** Look for the alert pattern in new output (plain text, across chunk edges). */
  private checkWatch(bytes: Uint8Array) {
    const w = this.meta?.watch
    if (!w) return
    const text = this.watchTail + toPlainText(this.watchDecoder.decode(bytes, { stream: true }))
    this.watchTail = text.slice(-Math.max(200, w.pattern.length * 2))
    let match: string | null = null
    if (w.regex) {
      try {
        const m = new RegExp(w.pattern, "m").exec(text)
        if (m) match = m[0]
      } catch {
        return
      }
    } else if (text.toLowerCase().includes(w.pattern.toLowerCase())) match = w.pattern
    if (!match || Date.now() - this.watchLast < 3000) return
    this.watchLast = Date.now()
    this.watchTail = ""
    const line = text.split("\n").find((l) => l.toLowerCase().includes(match!.toLowerCase()))?.trim().slice(0, 160) ?? match
    this.patch({ alertAt: Date.now(), ...(w.once ? { watch: null } : {}) })
    notify(`"${w.pattern}" on ${this.target.name}`, line)
    import("sonner").then(({ toast }) =>
      toast(`"${w.pattern}" appeared on ${this.target.name}`, {
        description: line,
        action: {
          label: "Show",
          onClick: () => {
            const app = useApp.getState()
            const found = app.findPaneBySession(this.id)
            if (!found) return
            app.setActiveTab(found.tab.id)
            app.focusPane(found.tab.id, found.pane.id)
            requestAnimationFrame(() => this.focus())
          },
        },
      })
    )
  }

  stopLog() {
    this.log?.close()
    this.log = null
    if (this.meta?.logPath) this.patch({ logPath: null })
  }

  private onEvent(ev: SessionEvent) {
    switch (ev.type) {
      case "status":
        this.patch({ status: ev.stage as SessionStatus, message: ev.message })
        break
      case "hostKey":
      case "passwordPrompt":
      case "usernamePrompt":
        this.patch({ prompt: ev })
        break
      case "info":
        // With jump hosts, each hop reports; keep the target's.
        if (ev.info.host === this.target.address || !this.meta?.info) this.patch({ info: ev.info })
        break
      case "forwards":
        this.patch({ forwards: ev.list })
        break
      case "banner":
        this.term.write(ev.text.replace(/\r?\n/g, "\r\n"))
        break
      case "connected":
        this.patch({ status: "connected", message: "", prompt: null, connectedAt: Date.now(), user: ev.username, via: ev.via, reconnectIn: null })
        this.reconnectAttempt = 0
        if (!this.target.username) this.target = { ...this.target, username: ev.username }
        this.focus()
        this.loadHistory()
        window.setTimeout(() => this.loadRemote(), 1200)
        this.dirState = { cwd: "~", prev: null, stack: [] }
        this.osc7 = false
        this.setCwd("~", "cd")
        window.setTimeout(() => this.cwdFromScreen(), 900)
        this.runStartup()
        break
      case "closed": {
        const wasConnected = this.meta?.status === "connected"
        this.backendId = null
        this.patch({ status: ev.error ? "error" : "closed", message: ev.reason, prompt: null })
        const color = ev.error ? "\x1b[31m" : DIM
        const why = ev.error ? ev.reason : wasConnected ? "Session ended" : ev.reason
        this.setAssist(EMPTY_ASSIST)
        // Dropped connections (not ones the user ended, and not failed logins) retry by themselves.
        const dropped = ev.error && (wasConnected || this.reconnectAttempt > 0) && !this.userClosed && !/authentication|host key/i.test(ev.reason)
        if (dropped && useSettings.getState().autoReconnect && !this.disposed) {
          this.term.write(`\r\n${color}${why}.${RESET}\r\n`)
          this.scheduleReconnect()
        } else {
          this.term.write(`\r\n${color}${why}.${RESET} ${DIM}Press Enter to reconnect.${RESET}\r\n`)
        }
        break
      }
    }
  }

  respond(reply: PromptReply) {
    this.patch({ prompt: null })
    if (this.backendId) api.sshRespond(this.backendId, reply).catch(() => {})
  }

  send(data: string) {
    if (!this.backendId || this.meta?.status !== "connected") return
    if (this.isLocal) api.ptyWrite(this.backendId, data).catch(() => {})
    else api.sshWrite(this.backendId, data).catch(() => {})
  }

  dispose() {
    this.disposed = true
    this.userClosed = true
    this.cancelReconnect()
    this.stopLog()
    this.stopRecording()
    if (this.backendId) (this.isLocal ? api.ptyClose(this.backendId) : api.sshClose(this.backendId)).catch(() => {})
    this.backendId = null
    window.clearTimeout(this.assistTimer)
    window.clearTimeout(this.quietTimer)
    this.term.dispose()
    this.el.remove()
  }

  // ---------- clipboard ----------

  paste(text: string) {
    if (!text) return
    const lines = text.split(/\r?\n/).filter((l, i, a) => l || i < a.length - 1)
    // Production hosts always ask; elsewhere, multi-line pastes ask unless the shell guards them.
    if (this.target.production || (useSettings.getState().confirmMultilinePaste && lines.length > 1 && !this.term.modes.bracketedPasteMode)) {
      this.patch({ pendingPaste: text, pendingRaw: false })
      return
    }
    this.term.paste(text)
  }

  /** Send text as if typed (snippets). Production hosts confirm first. */
  sendGuarded(text: string) {
    if (this.target.production) {
      this.patch({ pendingPaste: text, pendingRaw: true })
      return
    }
    this.send(text)
  }

  confirmPaste(ok: boolean) {
    const t = this.meta?.pendingPaste
    const raw = this.meta?.pendingRaw
    this.patch({ pendingPaste: null, pendingRaw: false })
    if (ok && t) {
      if (raw) this.send(t)
      else this.term.paste(t)
    }
    this.focus()
  }

  /** True when this terminal runs inside a tmux session that outlives it. */
  get keepsRunning() {
    const host = this.target.hostId ? useApp.getState().hosts.find((h) => h.id === this.target.hostId) : undefined
    return !!host?.tmux && !!this.target.tmux
  }

  /** End the tmux session on the server (closing the pane alone leaves it running). */
  async endServerSession() {
    if (!this.backendId || !this.target.tmux) return
    await api.sshExec(this.backendId, `tmux kill-session -t ${this.target.tmux}`)
  }

  /** Type a host's startup commands once the shell is ready. */
  private runStartup() {
    const host = this.target.hostId ? useApp.getState().hosts.find((h) => h.id === this.target.hostId) : undefined
    const lines = host?.startup?.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#")) ?? []
    if (host?.tmux) {
      // One tmux session per terminal, named once and kept (it's saved with the workspace), so
      // reconnecting, or reopening the app, attaches to the same one.
      if (!this.target.tmux) {
        this.target = { ...this.target, tmux: `notley-${this.id.slice(0, 8)}` }
        this.patch({ target: this.target })
      }
      lines.push(
        ` command -v tmux >/dev/null 2>&1 && exec tmux new-session -A -s ${this.target.tmux} || echo "tmux isn't installed on this server, so this shell won't survive a disconnect."`
      )
    }
    if (!lines.length) return
    // Wait for the login banner and prompt to finish arriving.
    let last = Date.now()
    const sub = this.term.onWriteParsed(() => (last = Date.now()))
    const started = Date.now()
    const tick = () => {
      if (this.meta?.status !== "connected") return sub.dispose()
      if (Date.now() - last < 400 && Date.now() - started < 5000) return void window.setTimeout(tick, 150)
      sub.dispose()
      for (const l of lines) this.send(l + "\r")
    }
    window.setTimeout(tick, 300)
  }

  // ---------- input tracking ----------

  private onKey(e: KeyboardEvent): boolean {
    if (e.type !== "keydown") return true
    const a = this.assist
    const mod = e.ctrlKey || e.altKey || e.metaKey || e.shiftKey

    if (a.menu) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        const n = a.menu.length
        this.setAssist({ menuIndex: (a.menuIndex + (e.key === "ArrowDown" ? 1 : n - 1)) % n })
        e.preventDefault()
        return false
      }
      if (e.key === "Enter" || e.key === "Tab") {
        const c = a.menu[a.menuIndex]
        if (c) this.acceptCompletion(c)
        e.preventDefault()
        return false
      }
      if (e.key === "Escape") {
        this.setAssist({ menu: null })
        return false
      }
      this.setAssist({ menu: null })
    }

    if (e.ctrlKey && e.code === "Space") {
      this.openMenu()
      e.preventDefault()
      return false
    }
    if (e.key === "ArrowRight" && !mod && a.ghost && a.cursor >= a.line.length) {
      this.send(a.ghost)
      this.setAssist({ ghost: "" })
      return false
    }
    if (e.altKey && e.key === "Enter") {
      const f = a.fix ?? a.outputFix
      if (f) {
        this.applyFix(f.command)
        e.preventDefault()
        return false
      }
    }
    // Copy: Ctrl+Shift+C, or Ctrl+C when text is selected.
    if (e.ctrlKey && (e.key === "C" || (e.key === "c" && !e.shiftKey && this.term.hasSelection()))) {
      if (this.term.hasSelection()) {
        copyText(this.term.getSelection())
        if (!e.shiftKey) this.term.clearSelection()
      }
      e.preventDefault()
      return false
    }
    if ((e.ctrlKey && e.shiftKey && e.key === "V") || (e.ctrlKey && !e.shiftKey && e.key === "v") || (e.shiftKey && e.key === "Insert")) {
      e.preventDefault()
      pasteText().then((t) => this.paste(t))
      return false
    }
    return true
  }

  private onUserData(data: string) {
    if (this.meta?.status === "closed" || this.meta?.status === "error") {
      if (data === "\r") this.connect()
      else if (data === "\x1b" && this.reconnectTimer) {
        this.cancelReconnect()
        this.term.write(`${DIM}Staying disconnected. Press Enter to reconnect.${RESET}\r\n`)
      }
      return
    }
    if (data.includes("\r")) {
      const r = this.readLine()
      if (r && r.text.trim() && this.term.buffer.active.type === "normal") {
        const cmd = r.text.trim()
        if (!r.text.startsWith(" ")) this.recordHistory(cmd)
        const marker = this.term.registerMarker(0)
        this.lastCommand = { text: cmd, marker }
        this.markCommand(marker)
        this.commandStartedAt = Date.now()
        this.pendingCd = this.osc7 ? undefined : cdTarget(cmd, this.dirState)
      }
      this.typing = false
      this.inputStart = null
      this.setAssist({ active: false, parts: [], fix: null, outputFix: null, ghost: "", menu: null })
    } else if (data === "\x03" || data === "\x04") {
      this.typing = false
      this.inputStart = null
    } else if (!this.typing) {
      this.typing = true
      if (!this.inputStart) this.inputStart = this.cursorPos()
    }
    this.send(data)
    broadcast(this.id, data)
    this.scheduleAssist()
  }

  private onOutput() {
    this.highlighter.schedule()
    if (!this.typing) this.inputStart = this.cursorPos()
    this.scheduleAssist()
    // Once output goes quiet after a command, check it for a fix.
    window.clearTimeout(this.quietTimer)
    if (this.lastCommand && !this.typing) this.quietTimer = window.setTimeout(() => this.checkLastOutput(), 250)
  }

  private cursorPos() {
    const b = this.term.buffer.active
    return { row: b.baseY + b.cursorY, col: b.cursorX }
  }

  /** The command line being edited: text after the prompt, and the cursor offset in it. */
  private readLine(): { text: string; cursor: number } | null {
    const b = this.term.buffer.active
    if (b.type === "alternate") return null
    const row = b.baseY + b.cursorY
    let start = row
    while (start > 0 && b.getLine(start)?.isWrapped) start--
    let end = row
    while (b.getLine(end + 1)?.isWrapped) end++
    const cols = this.term.cols
    let text = ""
    for (let r = start; r <= end; r++) text += b.getLine(r)?.translateToString(r === end) ?? ""
    const cursor = (row - start) * cols + b.cursorX
    let promptLen: number
    if (this.inputStart && this.inputStart.row >= start && this.inputStart.row <= end) {
      promptLen = (this.inputStart.row - start) * cols + this.inputStart.col
    } else {
      const m = text.match(PROMPT_RE)
      promptLen = m ? m[0].length : 0
    }
    promptLen = Math.min(promptLen, text.length)
    return { text: text.slice(promptLen).replace(/\s+$/, (sp) => (cursor - promptLen > text.length - promptLen - sp.length ? sp : "")), cursor: cursor - promptLen }
  }

  // ---------- command marks ----------

  private commandMarks: IMarker[] = []

  /** Remember where a command started, with a tick in the scrollbar, so you can jump back to it. */
  private markCommand(marker: IMarker) {
    this.commandMarks.push(marker)
    marker.onDispose(() => {
      const i = this.commandMarks.indexOf(marker)
      if (i >= 0) this.commandMarks.splice(i, 1)
    })
    const color = getComputedStyle(document.documentElement).getPropertyValue("--signal").trim() || "#888888"
    this.term.registerDecoration({ marker, overviewRulerOptions: { color, position: "left" } })
    if (this.commandMarks.length > 2000) this.commandMarks[0].dispose()
  }

  /** Scroll to the previous (-1) or next (1) command. Returns false when there's none. */
  jumpCommand(dir: -1 | 1): boolean {
    const b = this.term.buffer.active
    if (b.type === "alternate") return false
    const atBottom = b.viewportY >= b.baseY
    // From the bottom, "previous" means the last command, even if it's on screen.
    const from = atBottom && dir < 0 ? b.baseY + b.cursorY : b.viewportY
    const lines = this.commandMarks.filter((m) => !m.isDisposed && m.line >= 0).map((m) => m.line)
    const target = dir < 0 ? lines.filter((l) => l < from).pop() : lines.find((l) => l > from)
    if (target == null) {
      if (dir > 0 && !atBottom) {
        this.term.scrollToBottom()
        return true
      }
      return false
    }
    this.term.scrollToLine(target)
    return true
  }

  private recordHistory(cmd: string) {
    if (cmd.length > 2000) return
    this.history = [...this.history.filter((h) => h !== cmd), cmd].slice(-1000)
    historyCache.set(this.hostKey, this.history)
    api.historyAdd(this.hostKey, cmd).catch(() => {})
  }

  private async loadHistory() {
    const cached = historyCache.get(this.hostKey)
    if (cached) {
      this.history = cached
      return
    }
    try {
      this.history = await api.historyGet(this.hostKey)
      historyCache.set(this.hostKey, this.history)
    } catch {
      this.history = []
    }
  }

  // ---------- assist ----------

  private scheduleAssist() {
    window.clearTimeout(this.assistTimer)
    this.assistTimer = window.setTimeout(() => this.updateAssist(), 40)
  }

  private cellGeometry() {
    const screen = this.el.querySelector(".xterm-screen") as HTMLElement | null
    if (!screen) return null
    const w = screen.clientWidth / this.term.cols
    const h = screen.clientHeight / this.term.rows
    const hostRect = this.el.getBoundingClientRect()
    const r = screen.getBoundingClientRect()
    return { w, h, left: r.left - hostRect.left, top: r.top - hostRect.top }
  }

  private cursorPixel(offsetCols = 0) {
    const g = this.cellGeometry()
    const b = this.term.buffer.active
    if (!g || b.viewportY !== b.baseY) return null
    const col = b.cursorX + offsetCols
    return { x: g.left + col * g.w, y: g.top + b.cursorY * g.h, h: g.h }
  }

  private updateAssist() {
    if (this.disposed) return
    const s = useSettings.getState()
    if (!s.assistEnabled || this.meta?.status !== "connected") return
    const b = this.term.buffer.active
    if (b.type === "alternate") {
      if (this.assist.active || this.assist.menu) this.setAssist({ ...EMPTY_ASSIST })
      return
    }
    const r = this.readLine()
    if (!r || !this.typing) {
      if (this.assist.active) this.setAssist({ active: false, parts: [], fix: null, ghost: "", ghostPos: null })
      return
    }
    const remote = this.remote ?? undefined
    const line = r.text
    const parts = explain(line, remote)
    // Only fix typos once the user has moved past the word.
    const fix = s.assistFixes && /\S\s/.test(line) ? fixLine(line, remote) : null
    const atEnd = r.cursor >= line.length
    const g = s.assistGhost && atEnd ? ghost(line, this.history, remote) : ""
    this.setAssist({
      active: line.trim().length > 0,
      line,
      cursor: r.cursor,
      parts,
      fix: fix && fix.command !== line.trim() ? fix : null,
      ghost: g,
      ghostPos: g ? this.cursorPixel() : null,
      outputFix: line.trim() ? null : this.assist.outputFix,
    })
    this.maybeFetchMan(parts)
  }

  private checkLastOutput() {
    const s = useSettings.getState()
    const lc = this.lastCommand
    if (!lc || lc.marker.isDisposed || this.typing) return
    const b = this.term.buffer.active
    if (b.type === "alternate") return
    const from = lc.marker.line + 1
    const to = b.baseY + b.cursorY - 1
    const lines: string[] = []
    for (let r = Math.max(from, to - 80); r <= to; r++) lines.push(b.getLine(r)?.translateToString(true) ?? "")
    const output = lines.join("\n")
    this.settleCwd(output)
    this.maybeNotify()
    if (!s.assistFixes || !output.trim()) return
    const fix = fixFromOutput(lc.text, output, this.remote ?? undefined)
    this.setAssist({ outputFix: fix ? { ...fix, from: lc.text } : null })
  }

  /** The text typed at the prompt right now. */
  currentLine(): string {
    return this.readLine()?.text ?? ""
  }

  /** The last command run and what it printed, for "explain this". */
  lastCommandOutput(): { command: string; output: string } | null {
    const lc = this.lastCommand
    if (!lc || lc.marker.isDisposed) return null
    const b = this.term.buffer.active
    const from = lc.marker.line + 1
    const to = b.baseY + b.cursorY - 1
    const lines: string[] = []
    for (let r = Math.max(from, to - 120); r <= to; r++) lines.push(b.getLine(r)?.translateToString(true) ?? "")
    return { command: lc.text, output: lines.join("\n").trim() }
  }

  /** Notify when a long command finishes in a terminal you aren't looking at. */
  private maybeNotify() {
    const started = this.commandStartedAt
    if (!started || !this.lastCommand) return
    const b = this.term.buffer.active
    const line = b.getLine(b.baseY + b.cursorY)?.translateToString(false).slice(0, b.cursorX) ?? ""
    if (!/[$#%>❯»λ➜]\s?$/.test(line)) return // still running
    this.commandStartedAt = 0
    const s = useSettings.getState()
    const took = Date.now() - started
    if (!s.notifyLongCommands || took < s.notifyAfterSeconds * 1000) return
    const app = useApp.getState()
    const found = app.findPaneBySession(this.id)
    const looking = document.hasFocus() && app.view === "workspace" && !!found && app.activeTab === found.tab.id && found.tab.focused === found.pane.id
    if (!looking) notify(`Done on ${this.target.name}`, `${this.lastCommand.text} · took ${formatDuration(took)}`)
  }

  /** After a command finishes: take the directory from the prompt, or from a successful cd. */
  private settleCwd(output: string) {
    const pending = this.pendingCd
    this.pendingCd = undefined
    if (this.osc7 || this.cwdFromScreen()) return
    if (pending === undefined) return
    if (pending === null) {
      // Changed directory somewhere we can't follow from the command alone.
      this.patch({ cwdSource: null })
      return
    }
    if (CD_FAILED.test(output)) return
    this.dirState = pending
    this.setCwd(pending.cwd, "cd")
  }

  private openMenu() {
    const a = this.assist
    const r = this.readLine()
    if (!r) return
    const items = complete({ line: r.text, cursor: r.cursor }, this.history, this.remote ?? undefined, 14)
    // Add whole-line history matches.
    const prefix = r.text.trim()
    const hist = [...this.history]
      .reverse()
      .filter((h) => prefix && h.startsWith(prefix) && h !== prefix)
      .slice(0, 5)
      .map((h): Completion => ({ label: h, insert: h, kind: "history", detail: "history" }))
    const menu = [...hist, ...items]
    if (!menu.length) return
    const word = r.text.slice(0, r.cursor).match(/(\S*)$/)?.[1] ?? ""
    this.setAssist({ menu, menuIndex: 0, menuPos: this.cursorPixel(-word.length), line: a.line || r.text })
  }

  acceptCompletion(c: Completion) {
    const r = this.readLine()
    this.setAssist({ menu: null })
    if (!r) return
    if (c.kind === "history") {
      this.applyFix(c.insert, false)
      return
    }
    const word = r.text.slice(0, r.cursor).match(/(\S*)$/)?.[1] ?? ""
    this.send("\x7f".repeat([...word].length) + c.insert + " ")
  }

  /** Replace the whole line with `command` (Ctrl+E, Ctrl+U, then type it). */
  applyFix(command: string, focus = true) {
    if (!this.typing) {
      this.typing = true
      this.inputStart = this.cursorPos()
    }
    this.send("\x05\x15" + command)
    this.setAssist({ fix: null, outputFix: null })
    if (focus) this.focus()
  }

  /** Fetch (and cache) a man page from the server for a command path. */
  async loadMan(path: string[]): Promise<CommandSpec | null> {
    const key = path.join("-")
    if (!/^[\w.+-]+$/.test(key) || !this.backendId) return null
    const ctx = this.ensureRemote()
    if (ctx.man.has(key)) return ctx.man.get(key) ?? null
    if (this.manInFlight.has(key)) return null
    this.manInFlight.add(key)
    this.setAssist({ loadingMan: true })
    try {
      const r = await api.sshExec(
        this.backendId,
        `sh -c "MANWIDTH=100 MAN_KEEP_FORMATTING=0 man ${key} 2>/dev/null | col -bx 2>/dev/null || MANWIDTH=100 man ${key} 2>/dev/null"`
      )
      const spec = parseMan(path.join(" "), r.stdout)
      ctx.man.set(key, spec)
      return spec
    } catch {
      return null
    } finally {
      this.manInFlight.delete(key)
      this.setAssist({ loadingMan: false })
      this.scheduleAssist()
    }
  }

  private maybeFetchMan(parts: Part[]) {
    const s = useSettings.getState()
    if (!s.assistRemoteMan || !this.remote) return
    for (const p of parts) {
      const path = p.path ?? null
      if (p.role === "command" && !p.spec && path && this.remote.commands?.has(path[0])) this.loadMan(path)
    }
    const unknown = parts.find((p) => p.role === "unknown-option")
    if (unknown) {
      const cmd = [...parts].reverse().find((p) => (p.role === "command" || p.role === "subcommand") && p.start < unknown.start)
      if (cmd?.path) this.loadMan(cmd.path)
    }
  }

  private ensureRemote(): RemoteContext {
    let ctx = remoteCache.get(this.hostKey)
    if (!ctx) {
      ctx = { commands: null, man: new Map() }
      remoteCache.set(this.hostKey, ctx)
    }
    this.remote = ctx
    return ctx
  }

  private async loadRemote() {
    const ctx = this.ensureRemote()
    if (ctx.commands || !this.backendId || !useSettings.getState().assistRemoteMan) return
    try {
      const r = await api.sshExec(
        this.backendId,
        `sh -c "if command -v bash >/dev/null 2>&1; then bash -c 'compgen -c'; else ls /usr/local/bin /usr/bin /bin /usr/sbin /sbin; fi 2>/dev/null | sort -u | head -n 8000"`
      )
      const names = r.stdout
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => /^[\w.+-]+$/.test(l))
      if (names.length > 20) ctx.commands = new Set(names)
    } catch {
      /* the assistant still works from the built-in reference */
    }
  }
}

/** Mirror keystrokes to the other terminals in a tab that has broadcast on. */
function broadcast(fromId: string, data: string) {
  const app = useApp.getState()
  const tab = app.tabs.find((t) => t.broadcast && t.panes.some((p) => app.panes[p]?.sessionId === fromId))
  if (!tab) return
  for (const p of tab.panes) {
    const sid = app.panes[p]?.sessionId
    if (sid && sid !== fromId) registry.get(sid)?.send(data)
  }
}

// Apply settings changes to every open terminal.
useSettings.subscribe((s, prev) => {
  const keys: (keyof Settings)[] = [
    "fontId",
    "customFont",
    "fontSize",
    "lineHeight",
    "letterSpacing",
    "fontWeight",
    "fontWeightBold",
    "cursorStyle",
    "cursorBlink",
    "scrollback",
    "themeId",
    "customThemes",
    "webgl",
    "readableColors",
  ]
  if (keys.some((k) => s[k] !== prev[k])) for (const t of registry.values()) t.applySettings(s)
  if (s.highlightKeywords !== prev.highlightKeywords)
    for (const t of registry.values()) {
      t.highlighter.enabled = s.highlightKeywords
      if (!s.highlightKeywords) t.highlighter.clear()
    }
})

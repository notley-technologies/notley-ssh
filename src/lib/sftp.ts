import { Channel, invoke } from "@tauri-apps/api/core"
import { toast } from "sonner"
import { baseName, expandHome, joinPath, normalize, parentOf } from "./cwd"
import { errorMessage } from "./api"
import { getSession, useSessions } from "./session"
import { useSettings } from "./settings"
import { useApp } from "./store"

export type FsKind = "dir" | "file" | "link" | "other"

export type FsEntry = {
  name: string
  kind: FsKind
  size: number
  mtime: number
  perm: number
  user?: string
  group?: string
  /** For links: what the target is. */
  target?: "dir" | "file" | "broken"
  /** Lower-cased name, computed once for sorting and filtering. */
  lower?: string
}

type ListEvent = { type: "batch"; entries: FsEntry[] } | { type: "links"; targets: [string, "dir" | "file" | "broken"][] }
type ListResult = { path: string; count: number; cancelled: boolean }

export type TransferEvent =
  | { type: "progress"; bytes: number; total: number; file: string; filesDone: number }
  | { type: "done"; bytes: number; files: number; local?: string }
  | { type: "failed"; message: string }
  | { type: "cancelled" }

export const sftpApi = {
  home: (id: string) => invoke<string>("sftp_home", { id }),
  resolve: (id: string, path: string) => invoke<string>("sftp_resolve", { id, path }),
  list: (id: string, path: string, token: string, onEvent: (e: ListEvent) => void) => {
    const ch = new Channel<ListEvent>()
    ch.onmessage = onEvent
    return invoke<ListResult>("sftp_list", { id, path, token, onEvent: ch })
  },
  cancel: (id: string, token: string) => invoke<void>("sftp_cancel", { id, token }),
  stat: (id: string, path: string) => invoke<FsEntry>("sftp_stat", { id, path }),
  mkdir: (id: string, path: string) => invoke<void>("sftp_mkdir", { id, path }),
  touch: (id: string, path: string) => invoke<void>("sftp_touch", { id, path }),
  rename: (id: string, from: string, to: string) => invoke<void>("sftp_rename", { id, from, to }),
  chmod: (id: string, path: string, mode: number) => invoke<void>("sftp_chmod", { id, path, mode }),
  delete: (id: string, paths: string[], token: string) => invoke<number>("sftp_delete", { id, paths, token }),
  download: (id: string, paths: string[], localDir: string, token: string, onEvent: (e: TransferEvent) => void) => {
    const ch = new Channel<TransferEvent>()
    ch.onmessage = onEvent
    return invoke<void>("sftp_download", { id, paths, localDir, token, onEvent: ch })
  },
  upload: (id: string, paths: string[], remoteDir: string, token: string, onEvent: (e: TransferEvent) => void) => {
    const ch = new Channel<TransferEvent>()
    ch.onmessage = onEvent
    return invoke<void>("sftp_upload", { id, paths, remoteDir, token, onEvent: ch })
  },
}

export function joinRemote(dir: string, name: string) {
  return dir.endsWith("/") ? dir + name : `${dir}/${name}`
}

// ---------- directory cache ----------

type CachedDir = { entries: FsEntry[]; at: number; complete: boolean }

/**
 * Listings per server (not per session, so a second session to the same host
 * starts warm), least-recently-used first out. Big NFS folders are listed once
 * and then served instantly while a background refresh runs.
 */
class DirCache {
  private dirs = new Map<string, CachedDir>()
  private entries = 0
  private maxDirs = 400
  private maxEntries = 1_500_000

  get(key: string) {
    const d = this.dirs.get(key)
    if (d) {
      this.dirs.delete(key)
      this.dirs.set(key, d)
    }
    return d
  }

  set(key: string, d: CachedDir) {
    const old = this.dirs.get(key)
    if (old) this.entries -= old.entries.length
    this.dirs.delete(key)
    this.dirs.set(key, d)
    this.entries += d.entries.length
    while (this.dirs.size > this.maxDirs || this.entries > this.maxEntries) {
      const first = this.dirs.keys().next().value as string | undefined
      if (first === undefined || first === key) break
      this.entries -= this.dirs.get(first)?.entries.length ?? 0
      this.dirs.delete(first)
    }
  }

  invalidate(key: string) {
    const d = this.dirs.get(key)
    if (d) d.at = 0
  }
}

const caches = new Map<string, DirCache>()
function cacheFor(hostKey: string) {
  let c = caches.get(hostKey)
  if (!c) caches.set(hostKey, (c = new DirCache()))
  return c
}

/** Listings younger than this are shown without refetching. */
const FRESH_MS = 4000

// ---------- browser controller ----------

export type Transfer = {
  token: string
  kind: "download" | "upload"
  label: string
  bytes: number
  total: number
  file: string
  status: "running" | "done" | "failed" | "cancelled"
  message?: string
  localDir?: string
  /** Where a finished download landed. */
  localPath?: string
}

export type BrowserState = {
  path: string | null
  entries: FsEntry[]
  /** Bumped whenever `entries` changes, so memoized sorting knows to redo work. */
  version: number
  loading: boolean
  refreshing: boolean
  error: string | null
  follow: boolean
  home: string | null
  ready: boolean
  transfers: Transfer[]
  back: string[]
  forward: string[]
}

let seq = 0
const token = () => `t${Date.now().toString(36)}${(seq++).toString(36)}`

export class Browser {
  state: BrowserState = {
    path: null,
    entries: [],
    version: 0,
    loading: false,
    refreshing: false,
    error: null,
    follow: true,
    home: null,
    ready: false,
    transfers: [],
    back: [],
    forward: [],
  }
  private listeners = new Set<() => void>()
  private listToken: string | null = null
  private prefetching = new Set<string>()
  private unsubCwd: (() => void) | null = null
  /** Where to go on start instead of the shell's directory. */
  private initialPath: string | null = null

  readonly sessionId: string
  constructor(sessionId: string) {
    this.sessionId = sessionId
  }

  get backendId() {
    return getSession(this.sessionId)?.backendId ?? null
  }

  get hostKey() {
    return getSession(this.sessionId)?.hostKey ?? this.sessionId
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }
  getSnapshot = () => this.state

  private set(p: Partial<BrowserState>) {
    this.state = { ...this.state, ...p }
    for (const l of this.listeners) l()
  }

  /** Open SFTP and go to the shell's directory (or home). */
  async start() {
    if (this.state.ready || !this.backendId) return
    try {
      const home = await sftpApi.home(this.backendId)
      const s = getSession(this.sessionId)
      if (s) s.home = home
      this.set({ home, ready: true, error: null })
      const cwd = useSessions.getState().meta[this.sessionId]?.cwd
      const first = this.initialPath
      this.initialPath = null
      await this.go(first ?? (cwd ? expandHome(cwd, home) : home), false)
      this.watchCwd()
    } catch (e) {
      this.set({ error: errorMessage(e), ready: false })
    }
  }

  private watchCwd() {
    this.unsubCwd?.()
    let last = useSessions.getState().meta[this.sessionId]?.cwd ?? null
    this.unsubCwd = useSessions.subscribe((st) => {
      const cwd = st.meta[this.sessionId]?.cwd ?? null
      if (cwd === last) return
      last = cwd
      if (cwd && this.state.follow) this.go(expandHome(cwd, this.state.home), true, true)
    })
  }

  /** Show a folder, whether or not the browser has started yet. */
  openPath(path: string) {
    if (this.state.ready) this.go(path)
    else this.initialPath = path
  }

  setFollow(follow: boolean) {
    this.set({ follow })
    const cwd = useSessions.getState().meta[this.sessionId]?.cwd
    if (follow && cwd) this.go(expandHome(cwd, this.state.home), true, true)
  }

  private key(path: string) {
    return normalize(expandHome(path, this.state.home))
  }

  /** Navigate. Shows a cached listing at once, then refreshes it in the background. */
  async go(path: string, pushHistory = true, fromFollow = false) {
    const id = this.backendId
    if (!id) return
    const key = this.key(path)
    if (key === this.state.path && fromFollow) return
    if (this.listToken) sftpApi.cancel(id, this.listToken).catch(() => {})
    const cache = cacheFor(this.hostKey)
    const cached = cache.get(key)
    const back = pushHistory && this.state.path && this.state.path !== key ? [...this.state.back, this.state.path].slice(-100) : this.state.back
    const forward = pushHistory ? [] : this.state.forward
    if (cached) {
      this.set({ path: key, entries: cached.entries, version: this.state.version + 1, loading: false, error: null, back, forward })
      if (cached.complete && Date.now() - cached.at < FRESH_MS) return
      this.set({ refreshing: true })
    } else {
      this.set({ path: key, entries: [], version: this.state.version + 1, loading: true, error: null, back, forward })
    }
    await this.fetch(key, !!cached)
  }

  private async fetch(key: string, haveCached: boolean) {
    const id = this.backendId
    if (!id) return
    const t = token()
    this.listToken = t
    const acc: FsEntry[] = []
    let flushTimer = 0
    const flush = () => {
      flushTimer = 0
      // While refreshing, keep the cached listing up until the new one is complete.
      if (this.listToken !== t || haveCached) return
      this.set({ entries: acc.slice(), version: this.state.version + 1 })
    }
    const linkTargets = new Map<string, FsEntry["target"]>()
    try {
      const res = await sftpApi.list(id, key, t, (ev) => {
        if (this.listToken !== t) return
        if (ev.type === "batch") {
          for (const e of ev.entries) {
            e.lower = e.name.toLowerCase()
            acc.push(e)
          }
          if (!flushTimer) flushTimer = window.setTimeout(flush, acc.length < 2000 ? 16 : 90)
        } else {
          for (const [name, target] of ev.targets) linkTargets.set(name, target)
        }
      })
      window.clearTimeout(flushTimer)
      if (this.listToken !== t || res.cancelled) return
      if (linkTargets.size) for (const e of acc) if (e.kind === "link") e.target = linkTargets.get(e.name)
      const cache = cacheFor(this.hostKey)
      const entry = { entries: acc, at: Date.now(), complete: true }
      cache.set(key, entry)
      if (res.path !== key) cache.set(res.path, entry)
      this.set({ entries: acc, version: this.state.version + 1, loading: false, refreshing: false, error: null })
    } catch (e) {
      window.clearTimeout(flushTimer)
      if (this.listToken !== t) return
      this.set({ loading: false, refreshing: false, error: errorMessage(e) })
    } finally {
      if (this.listToken === t) this.listToken = null
    }
  }

  refresh() {
    if (!this.state.path) return
    cacheFor(this.hostKey).invalidate(this.state.path)
    this.go(this.state.path, false)
  }

  /** Warm the cache for a folder the pointer is resting on. */
  prefetch(path: string) {
    const id = this.backendId
    const key = this.key(path)
    const cache = cacheFor(this.hostKey)
    if (!id || cache.get(key) || this.prefetching.has(key) || this.prefetching.size >= 2) return
    this.prefetching.add(key)
    const acc: FsEntry[] = []
    sftpApi
      .list(id, key, token(), (ev) => {
        if (ev.type === "batch") for (const e of ev.entries) acc.push(Object.assign(e, { lower: e.name.toLowerCase() }))
      })
      .then((r) => {
        if (!r.cancelled && acc.length < 200_000) cache.set(key, { entries: acc, at: Date.now(), complete: true })
      })
      .catch(() => {})
      .finally(() => this.prefetching.delete(key))
  }

  up() {
    if (this.state.path) this.go(parentOf(this.state.path))
  }

  goBack() {
    const back = [...this.state.back]
    const prev = back.pop()
    if (!prev || !this.state.path) return
    this.set({ back, forward: [this.state.path, ...this.state.forward] })
    this.go(prev, false)
  }

  goForward() {
    const [next, ...forward] = this.state.forward
    if (!next || !this.state.path) return
    this.set({ forward, back: [...this.state.back, this.state.path] })
    this.go(next, false)
  }

  /** Apply a change to the current listing without refetching. */
  patchEntries(fn: (entries: FsEntry[]) => FsEntry[]) {
    if (!this.state.path) return
    const entries = fn(this.state.entries)
    cacheFor(this.hostKey).set(this.state.path, { entries, at: Date.now(), complete: true })
    this.set({ entries, version: this.state.version + 1 })
  }

  invalidate(path: string) {
    cacheFor(this.hostKey).invalidate(this.key(path))
  }

  // ---------- transfers ----------

  private updateTransfer(tok: string, p: Partial<Transfer>) {
    this.set({ transfers: this.state.transfers.map((x) => (x.token === tok ? { ...x, ...p } : x)) })
  }

  private track(kind: Transfer["kind"], label: string, localDir: string | undefined, start: (tok: string, on: (e: TransferEvent) => void) => Promise<void>, onDone?: () => void) {
    const tok = token()
    this.set({ transfers: [...this.state.transfers, { token: tok, kind, label, bytes: 0, total: 0, file: "", status: "running", localDir }] })
    const on = (e: TransferEvent) => {
      if (e.type === "progress") this.updateTransfer(tok, { bytes: e.bytes, total: e.total, file: e.file })
      else if (e.type === "done") {
        this.updateTransfer(tok, { status: "done", localPath: e.local, bytes: e.bytes, total: Math.max(e.bytes, this.state.transfers.find((x) => x.token === tok)?.total ?? 0) })
        onDone?.()
        window.setTimeout(() => this.dismissTransfer(tok), 8000)
      } else if (e.type === "failed") this.updateTransfer(tok, { status: "failed", message: e.message })
      else this.updateTransfer(tok, { status: "cancelled" })
    }
    start(tok, on).catch((e) => this.updateTransfer(tok, { status: "failed", message: errorMessage(e) }))
    return tok
  }

  download(paths: string[], localDir: string) {
    const id = this.backendId
    if (!id || !paths.length) return
    const label = paths.length === 1 ? baseName(paths[0]) : `${paths.length} items`
    this.track("download", label, localDir, (tok, on) => sftpApi.download(id, paths, localDir, tok, on))
  }

  upload(localPaths: string[], remoteDir = this.state.path): string | undefined {
    const id = this.backendId
    if (!id || !remoteDir || !localPaths.length) return
    const label = localPaths.length === 1 ? baseName(localPaths[0].replace(/\\/g, "/")) : `${localPaths.length} items`
    return this.track("upload", label, undefined, (tok, on) => sftpApi.upload(id, localPaths, remoteDir, tok, on), () => {
      this.invalidate(remoteDir)
      if (this.state.path === this.key(remoteDir)) this.refresh()
    })
  }

  cancelTransfer(tok: string) {
    const id = this.backendId
    if (id) sftpApi.cancel(id, tok).catch(() => {})
  }

  dismissTransfer(tok: string) {
    this.set({ transfers: this.state.transfers.filter((x) => x.token !== tok || x.status === "running") })
  }

  dispose() {
    this.unsubCwd?.()
    const id = this.backendId
    if (id && this.listToken) sftpApi.cancel(id, this.listToken).catch(() => {})
  }
}

const browsers = new Map<string, Browser>()

export function browserFor(sessionId: string) {
  let b = browsers.get(sessionId)
  if (!b) browsers.set(sessionId, (b = new Browser(sessionId)))
  return b
}

export function disposeBrowser(sessionId: string) {
  browsers.get(sessionId)?.dispose()
  browsers.delete(sessionId)
}

// ---------- helpers used from the terminal ----------

async function homeFor(sessionId: string): Promise<string> {
  const s = getSession(sessionId)
  if (!s?.backendId) throw new Error("This terminal isn't connected.")
  const b = browserFor(sessionId)
  if (b.state.home) return b.state.home
  if (!s.home) s.home = await sftpApi.home(s.backendId)
  return s.home
}

/** Resolve a path typed or printed in a terminal against the shell's current folder. */
export async function resolveFromShell(sessionId: string, path: string): Promise<string> {
  const home = await homeFor(sessionId)
  if (path.startsWith("/")) return normalize(path)
  if (path === "~" || path.startsWith("~/")) return normalize(expandHome(path, home))
  const cwd = useSessions.getState().meta[sessionId]?.cwd ?? "~"
  return normalize(joinPath(expandHome(cwd, home), path))
}

const localName = (p: string) => baseName(p.replace(/\\/g, "/"))

/** Upload local files into the folder the shell is in, with progress in a toast. */
export async function uploadToShellFolder(sessionId: string, localPaths: string[]) {
  const dir = await resolveFromShell(sessionId, ".")
  const b = browserFor(sessionId)
  const tok = b.upload(localPaths, dir)
  if (!tok) return
  const label = localPaths.length === 1 ? localName(localPaths[0]) : `${localPaths.length} items`
  const id = toast.loading(`Uploading ${label} to ${dir}`)
  const unsub = b.subscribe(() => {
    const t = b.state.transfers.find((x) => x.token === tok)
    if (!t) return void unsub()
    if (t.status === "running") {
      if (t.total) toast.loading(`Uploading ${label} to ${dir} · ${Math.floor((t.bytes / t.total) * 100)}%`, { id })
      return
    }
    unsub()
    if (t.status === "done") toast.success(`Uploaded ${label} to ${dir}`, { id })
    else if (t.status === "failed") toast.error(`Couldn't upload ${label}: ${t.message ?? "unknown error"}`, { id })
    else toast(`Upload of ${label} cancelled`, { id })
  })
}

/** Open a path from the terminal: folders in the file browser, files in the editor. */
export async function openFromShell(sessionId: string, path: string) {
  const s = getSession(sessionId)
  if (!s?.backendId) return
  try {
    let full = await resolveFromShell(sessionId, path)
    let entry = await sftpApi.stat(s.backendId, full)
    if (entry.kind === "link") {
      full = await sftpApi.resolve(s.backendId, full)
      entry = await sftpApi.stat(s.backendId, full)
    }
    if (entry.kind === "dir") {
      const b = browserFor(sessionId)
      b.setFollow(false)
      b.openPath(full)
      useSettings.getState().set({ filesOpen: true })
    } else if (entry.kind === "file") {
      useApp.getState().openEditor(sessionId, full)
    } else toast(`${baseName(full)} isn't a regular file or folder.`)
  } catch {
    toast(`There's no file or folder called ${path} in ${useSessions.getState().meta[sessionId]?.cwd ?? "this folder"}.`)
  }
}

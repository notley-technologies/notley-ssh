import { toast } from "sonner"
import { api, parseTarget, type Host, type ShellInfo } from "./api"
import { dirtyPanes } from "./dirty"
import { disposeBrowser } from "./sftp"
import { createSession, disposeSession, getSession, useSessions, type Target } from "./session"
import { useApp } from "./store"

export type Where = "auto" | "tab" | { pane: string }

export function targetFor(host: Host): Target {
  return {
    hostId: host.id,
    name: host.name || host.address,
    address: host.address,
    port: host.port,
    username: host.username,
    color: host.color,
    production: !!host.production,
  }
}

/** Open a session for `target`. "auto" uses the focused pane if it's empty, otherwise a new tab. */
export function openSession(target: Target, where: Where = "auto"): string {
  const app = useApp.getState()
  const sessionId = createSession(target)
  let paneId: string
  if (where === "tab") {
    paneId = app.newTab(sessionId)
  } else if (where === "auto") {
    const focused = app.focusedPane()
    if (focused && !focused.sessionId && app.view === "workspace") {
      paneId = focused.id
      app.setPaneSession(paneId, sessionId)
    } else {
      paneId = app.newTab(sessionId)
    }
  } else {
    paneId = where.pane
    disposeSession(app.panes[paneId]?.sessionId)
    app.setPaneSession(paneId, sessionId)
  }
  app.setView("workspace")
  // Wait for the pane to mount so the terminal has a size before connecting.
  requestAnimationFrame(() => requestAnimationFrame(() => getSession(sessionId)?.connect()))
  return sessionId
}

/** Open a local shell (PowerShell, bash, WSL...) on this computer. */
export function openLocal(shell: ShellInfo, where: Where = "auto") {
  return openSession({ kind: "local", shell: shell.id, name: shell.name, address: "", port: 0, username: "" }, where)
}

let shellsPromise: Promise<ShellInfo[]> | null = null
/** Local shells, detected once. */
export function localShells() {
  shellsPromise ??= api.localShells().catch(() => [])
  return shellsPromise
}

export function connectHost(host: Host, where: Where = "auto") {
  return openSession(targetFor(host), where)
}

export function quickConnect(input: string, where: Where = "auto"): boolean {
  const t = parseTarget(input)
  if (!t) {
    toast.error("Use user@host, host:port or user@host:port")
    return false
  }
  const known = useApp.getState().hosts.find(
    (h) => h.address === t.address && h.port === t.port && (!t.username || h.username === t.username)
  )
  if (known) connectHost(known, where)
  else openSession({ name: t.address, ...t }, where)
  return true
}

/** Ask (with a toast, not a dialog) before closing editors with unsaved edits. */
function guardUnsaved(paneIds: string[], close: () => void): boolean {
  const dirty = paneIds.filter((p) => dirtyPanes.has(p))
  if (!dirty.length) return false
  toast.warning(dirty.length === 1 ? "A file has unsaved changes" : `${dirty.length} files have unsaved changes`, {
    action: {
      label: "Close anyway",
      onClick: () => {
        for (const p of dirty) dirtyPanes.delete(p)
        close()
      },
    },
  })
  return true
}

export function closePane(tabId: string, paneId: string) {
  if (guardUnsaved([paneId], () => closePane(tabId, paneId))) return
  const sessionId = useApp.getState().closePane(tabId, paneId)
  if (sessionId) disposeBrowser(sessionId)
  disposeSession(sessionId)
}

export function closeTab(tabId: string) {
  const tab = useApp.getState().tabs.find((t) => t.id === tabId)
  if (tab && guardUnsaved(tab.panes, () => closeTab(tabId))) return
  for (const s of useApp.getState().closeTab(tabId)) {
    disposeBrowser(s)
    disposeSession(s)
  }
}

export function duplicateSession(sessionId: string, where: Where = "tab") {
  const meta = useSessions.getState().meta[sessionId]
  if (meta) openSession({ ...meta.target }, where)
}

export function splitWith(tabId: string, paneId: string, direction: "right" | "down", duplicate: boolean) {
  const app = useApp.getState()
  const sourceSession = app.panes[paneId]?.sessionId
  const newPane = app.splitPane(tabId, paneId, direction)
  if (!newPane) {
    toast("A tab holds up to four panes")
    return
  }
  if (duplicate && sourceSession) duplicateSession(sourceSession, { pane: newPane })
}

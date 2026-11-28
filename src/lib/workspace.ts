import { api } from "./api"
import { createSession, getSession, useSessions, type Target } from "./session"
import { useSettings } from "./settings"
import { LAYOUT_SLOTS, useApp, type LayoutId, type Pane, type Tab } from "./store"

type SavedPane = { target: Target } | null
type SavedTab = { layout: LayoutId; title?: string; broadcast?: boolean; focused: number; panes: SavedPane[] }
type Saved = { version: 1; active: number; tabs: SavedTab[] }

function snapshot(): Saved {
  const app = useApp.getState()
  const meta = useSessions.getState().meta
  const tabs: SavedTab[] = app.tabs.map((t) => ({
    layout: t.layout,
    title: t.title,
    broadcast: t.broadcast,
    focused: Math.max(0, t.panes.indexOf(t.focused)),
    panes: t.panes.map((pid) => {
      const sid = app.panes[pid]?.sessionId
      const target = sid ? meta[sid]?.target : undefined
      // Editors and empty panes come back empty.
      return target ? { target } : null
    }),
  }))
  return { version: 1, active: Math.max(0, app.tabs.findIndex((t) => t.id === app.activeTab)), tabs }
}

let timer: number | undefined
let last = ""
let started = false

/** Save the open tabs (to the encrypted vault) shortly after they change. */
export function startWorkspaceAutosave() {
  if (started) return
  started = true
  const schedule = () => {
    window.clearTimeout(timer)
    timer = window.setTimeout(() => {
      if (!useApp.getState().vault?.unlocked) return
      const json = JSON.stringify(snapshot())
      if (json === last) return
      last = json
      api.workspaceSave(json).catch(() => {})
    }, 1000)
  }
  useApp.subscribe((s, p) => {
    if (s.tabs !== p.tabs || s.panes !== p.panes || s.activeTab !== p.activeTab) schedule()
  })
}

/** Reopen the tabs from last time. Only runs when no tabs are open. */
export async function restoreWorkspace() {
  if (!useSettings.getState().restoreTabs || useApp.getState().tabs.length) return
  let saved: Saved | null = null
  try {
    const json = await api.workspaceLoad()
    saved = json ? (JSON.parse(json) as Saved) : null
  } catch {
    return
  }
  if (!saved?.tabs?.length || useApp.getState().tabs.length) return
  const hosts = useApp.getState().hosts
  const panes: Record<string, Pane> = {}
  const tabs: Tab[] = []
  const toConnect: string[] = []
  for (const st of saved.tabs) {
    const ids: string[] = []
    for (const p of st.panes.slice(0, LAYOUT_SLOTS[st.layout] ?? 4)) {
      const id = crypto.randomUUID()
      let sessionId: string | null = null
      if (p?.target) {
        // Pick up edits to saved hosts; drop hosts that were deleted.
        const host = p.target.hostId ? hosts.find((h) => h.id === p.target.hostId) : undefined
        const target: Target | null = p.target.hostId
          ? host
            ? { ...p.target, name: host.name, address: host.address, port: host.port, username: host.username, color: host.color }
            : null
          : p.target
        if (target) {
          sessionId = createSession(target)
          toConnect.push(sessionId)
        }
      }
      panes[id] = { id, sessionId }
      ids.push(id)
    }
    if (!ids.length) continue
    while (ids.length < (LAYOUT_SLOTS[st.layout] ?? 1)) {
      const id = crypto.randomUUID()
      panes[id] = { id, sessionId: null }
      ids.push(id)
    }
    tabs.push({ id: crypto.randomUUID(), layout: st.layout, panes: ids, focused: ids[Math.min(st.focused, ids.length - 1)], title: st.title, broadcast: st.broadcast })
  }
  if (!tabs.length) return
  useApp.setState({ tabs, panes, activeTab: tabs[Math.min(saved.active, tabs.length - 1)].id, view: "workspace" })
  // Connect once the panes have mounted and have a size, a little apart.
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      toConnect.forEach((id, i) => window.setTimeout(() => getSession(id)?.connect(), i * 150))
    })
  )
}

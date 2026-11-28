import { create } from "zustand"
import { api, type Credential, type Host, type SshKey, type VaultStatus } from "./api"

export type View = "workspace" | "fleet" | "keys" | "vault" | "appearance" | "settings"

export type LayoutId = "single" | "cols" | "rows" | "main-stack" | "cols3" | "grid"

export const LAYOUT_SLOTS: Record<LayoutId, number> = {
  single: 1,
  cols: 2,
  rows: 2,
  "main-stack": 3,
  cols3: 3,
  grid: 4,
}

export const LAYOUT_LABELS: Record<LayoutId, string> = {
  single: "Single",
  cols: "Side by side",
  rows: "Stacked",
  "main-stack": "Main + stack",
  cols3: "Three columns",
  grid: "Grid",
}

export function layoutFor(count: number, prefer?: LayoutId): LayoutId {
  if (prefer && LAYOUT_SLOTS[prefer] === count) return prefer
  if (count <= 1) return "single"
  if (count === 2) return "cols"
  if (count === 3) return "main-stack"
  return "grid"
}

/** A pane holds a terminal session, a remote file editor, or nothing yet. */
export type Pane = { id: string; sessionId: string | null; editor?: { sessionId: string; path: string }; player?: { path: string } }
/** `broadcast`: typing in one pane goes to every terminal in the tab. */
export type Tab = { id: string; layout: LayoutId; panes: string[]; focused: string; broadcast?: boolean; title?: string; zoomed?: string }

const uid = () => crypto.randomUUID()

type AppStore = {
  vault: VaultStatus | null
  view: View
  hosts: Host[]
  credentials: Credential[]
  keys: SshKey[]
  tabs: Tab[]
  panes: Record<string, Pane>
  activeTab: string | null

  setView: (v: View) => void
  refreshVault: () => Promise<VaultStatus>
  loadData: () => Promise<void>
  refreshHosts: () => Promise<void>
  refreshCredentials: () => Promise<void>
  refreshKeys: () => Promise<void>
  locked: () => void

  newTab: (sessionId?: string | null) => string
  closeTab: (tabId: string) => string[]
  setActiveTab: (tabId: string) => void
  setLayout: (tabId: string, layout: LayoutId) => void
  focusPane: (tabId: string, paneId: string) => void
  setPaneSession: (paneId: string, sessionId: string | null) => void
  splitPane: (tabId: string, paneId: string, direction: "right" | "down") => string | null
  closePane: (tabId: string, paneId: string) => string | null
  movePane: (fromTab: string, paneId: string, toTab: string | null) => void
  findPaneBySession: (sessionId: string) => { tab: Tab; pane: Pane } | null
  focusedPane: () => Pane | null
  setBroadcast: (tabId: string, on: boolean) => void
  moveTab: (from: number, to: number) => void
  renameTab: (tabId: string, title: string) => void
  openEditor: (sessionId: string, path: string) => void
  openPlayer: (path: string) => void
  toggleZoom: (tabId: string, paneId: string) => void
}

export const useApp = create<AppStore>((set, get) => ({
  vault: null,
  view: "workspace",
  hosts: [],
  credentials: [],
  keys: [],
  tabs: [],
  panes: {},
  activeTab: null,

  setView: (view) => set({ view }),
  async refreshVault() {
    const vault = await api.vaultStatus()
    set({ vault })
    return vault
  },
  async loadData() {
    const [hosts, credentials, keys] = await Promise.all([api.hostList(), api.credentialList(), api.keyList()])
    set({ hosts, credentials, keys })
  },
  refreshHosts: async () => set({ hosts: await api.hostList() }),
  refreshCredentials: async () => set({ credentials: await api.credentialList() }),
  refreshKeys: async () => set({ keys: await api.keyList() }),
  locked: () =>
    set((s) => ({
      vault: s.vault ? { ...s.vault, unlocked: false } : s.vault,
      hosts: [],
      credentials: [],
      keys: [],
    })),

  newTab(sessionId = null) {
    const pane: Pane = { id: uid(), sessionId }
    const tab: Tab = { id: uid(), layout: "single", panes: [pane.id], focused: pane.id }
    set((s) => ({
      tabs: [...s.tabs, tab],
      panes: { ...s.panes, [pane.id]: pane },
      activeTab: tab.id,
      view: "workspace",
    }))
    return pane.id
  },
  closeTab(tabId) {
    const s = get()
    const tab = s.tabs.find((t) => t.id === tabId)
    if (!tab) return []
    const sessions = tab.panes.map((p) => s.panes[p]?.sessionId).filter(Boolean) as string[]
    const panes = { ...s.panes }
    for (const p of tab.panes) delete panes[p]
    const idx = s.tabs.findIndex((t) => t.id === tabId)
    const tabs = s.tabs.filter((t) => t.id !== tabId)
    const activeTab = s.activeTab === tabId ? (tabs[Math.min(idx, tabs.length - 1)]?.id ?? null) : s.activeTab
    set({ tabs, panes, activeTab })
    return sessions
  },
  setActiveTab: (activeTab) => set({ activeTab, view: "workspace" }),
  setLayout(tabId, layout) {
    const s = get()
    const tab = s.tabs.find((t) => t.id === tabId)
    if (!tab) return
    const slots = LAYOUT_SLOTS[layout]
    const panes = { ...s.panes }
    let ids = [...tab.panes]
    const newTabs: Tab[] = []
    if (ids.length < slots) {
      while (ids.length < slots) {
        const p: Pane = { id: uid(), sessionId: null }
        panes[p.id] = p
        ids.push(p.id)
      }
    } else if (ids.length > slots) {
      // Keep the panes that have sessions; move the overflow to their own tabs.
      const withSession = ids.filter((id) => panes[id]?.sessionId)
      const empty = ids.filter((id) => !panes[id]?.sessionId)
      const ordered = [...withSession, ...empty]
      const keep = ordered.slice(0, slots)
      const overflow = ordered.slice(slots)
      ids = tab.panes.filter((id) => keep.includes(id))
      for (const id of overflow) {
        if (panes[id]?.sessionId) newTabs.push({ id: uid(), layout: "single", panes: [id], focused: id })
        else delete panes[id]
      }
    }
    const focused = ids.includes(tab.focused) ? tab.focused : ids[0]
    set({
      panes,
      tabs: [...s.tabs.map((t) => (t.id === tabId ? { ...t, layout, panes: ids, focused, zoomed: undefined } : t)), ...newTabs],
    })
  },
  focusPane: (tabId, paneId) =>
    set((s) => ({ tabs: s.tabs.map((t) => (t.id === tabId ? { ...t, focused: paneId } : t)) })),
  setPaneSession: (paneId, sessionId) =>
    set((s) => (s.panes[paneId] ? { panes: { ...s.panes, [paneId]: { ...s.panes[paneId], sessionId } } } : {})),
  splitPane(tabId, paneId, direction) {
    const s = get()
    const tab = s.tabs.find((t) => t.id === tabId)
    if (!tab || tab.panes.length >= 4) return null
    const n = tab.panes.length
    const next: LayoutId =
      n === 1 ? (direction === "right" ? "cols" : "rows") : n === 2 ? (tab.layout === "rows" ? "main-stack" : direction === "down" ? "main-stack" : "cols3") : "grid"
    const p: Pane = { id: uid(), sessionId: null }
    const at = tab.panes.indexOf(paneId)
    const ids = [...tab.panes]
    ids.splice(at + 1, 0, p.id)
    set({
      panes: { ...s.panes, [p.id]: p },
      tabs: s.tabs.map((t) => (t.id === tabId ? { ...t, layout: next, panes: ids, focused: p.id } : t)),
    })
    return p.id
  },
  closePane(tabId, paneId) {
    const s = get()
    const tab = s.tabs.find((t) => t.id === tabId)
    if (!tab) return null
    const sessionId = s.panes[paneId]?.sessionId ?? null
    if (tab.panes.length === 1) {
      get().closeTab(tabId)
      return sessionId
    }
    const ids = tab.panes.filter((p) => p !== paneId)
    const panes = { ...s.panes }
    delete panes[paneId]
    set({
      panes,
      tabs: s.tabs.map((t) =>
        t.id === tabId
          ? { ...t, panes: ids, layout: layoutFor(ids.length, t.layout), focused: t.focused === paneId ? ids[0] : t.focused, zoomed: t.zoomed === paneId ? undefined : t.zoomed }
          : t
      ),
    })
    return sessionId
  },
  movePane(fromTab, paneId, toTab) {
    const s = get()
    const from = s.tabs.find((t) => t.id === fromTab)
    if (!from) return
    const remaining = from.panes.filter((p) => p !== paneId)
    let tabs = s.tabs
      .map((t) =>
        t.id === fromTab
          ? { ...t, panes: remaining, layout: layoutFor(remaining.length, t.layout), focused: remaining.includes(t.focused) ? t.focused : remaining[0] }
          : t
      )
      .filter((t) => t.panes.length > 0)
    let active = s.activeTab
    if (toTab) {
      tabs = tabs.map((t) =>
        t.id === toTab && t.panes.length < 4
          ? { ...t, panes: [...t.panes, paneId], layout: layoutFor(t.panes.length + 1), focused: paneId }
          : t
      )
      active = toTab
    } else {
      const t: Tab = { id: uid(), layout: "single", panes: [paneId], focused: paneId }
      tabs = [...tabs, t]
      active = t.id
    }
    set({ tabs, activeTab: active })
  },
  findPaneBySession(sessionId) {
    const s = get()
    for (const tab of s.tabs) {
      for (const pid of tab.panes) {
        if (s.panes[pid]?.sessionId === sessionId) return { tab, pane: s.panes[pid] }
      }
    }
    return null
  },
  moveTab: (from, to) =>
    set((s) => {
      if (from === to || from < 0 || from >= s.tabs.length) return {}
      const tabs = [...s.tabs]
      const [t] = tabs.splice(from, 1)
      tabs.splice(Math.max(0, Math.min(tabs.length, to)), 0, t)
      return { tabs }
    }),
  renameTab: (tabId, title) => set((s) => ({ tabs: s.tabs.map((t) => (t.id === tabId ? { ...t, title: title || undefined } : t)) })),
  setBroadcast: (tabId, on) => set((s) => ({ tabs: s.tabs.map((t) => (t.id === tabId ? { ...t, broadcast: on } : t)) })),
  openEditor(sessionId, path) {
    // Reuse an editor already open on this file.
    const s = get()
    for (const tab of s.tabs)
      for (const pid of tab.panes) {
        const e = s.panes[pid]?.editor
        if (e && e.sessionId === sessionId && e.path === path) {
          set({ activeTab: tab.id, view: "workspace", tabs: s.tabs.map((t) => (t.id === tab.id ? { ...t, focused: pid } : t)) })
          return
        }
      }
    const paneId = get().newTab(null)
    set((st) => ({ panes: { ...st.panes, [paneId]: { ...st.panes[paneId], editor: { sessionId, path } } } }))
  },
  toggleZoom: (tabId, paneId) =>
    set((s) => ({ tabs: s.tabs.map((t) => (t.id === tabId ? { ...t, zoomed: t.zoomed === paneId ? undefined : paneId, focused: paneId } : t)) })),
  openPlayer(path) {
    const paneId = get().newTab(null)
    set((st) => ({ panes: { ...st.panes, [paneId]: { ...st.panes[paneId], player: { path } } } }))
  },
  focusedPane() {
    const s = get()
    const tab = s.tabs.find((t) => t.id === s.activeTab)
    return tab ? (s.panes[tab.focused] ?? null) : null
  },
}))

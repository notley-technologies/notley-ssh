import { useEffect } from "react"
import { closePane, splitWith } from "./actions"
import { getSession } from "./session"
import { useSettings } from "./settings"
import { useApp } from "./store"

export const SHORTCUTS: { keys: string; what: string }[] = [
  { keys: "Ctrl+Shift+P / Ctrl+Shift+K", what: "Command palette" },
  { keys: "Ctrl+= / Ctrl+- / Ctrl+0", what: "Bigger / smaller / default text" },
  { keys: "Ctrl+Shift+T", what: "New tab" },
  { keys: "Ctrl+Shift+W", what: "Close the focused pane" },
  { keys: "Ctrl+Tab / Ctrl+Shift+Tab", what: "Next / previous tab" },
  { keys: "Ctrl+Shift+D", what: "Split right (same host)" },
  { keys: "Ctrl+Shift+E", what: "Split down (same host)" },
  { keys: "Alt+Arrow keys", what: "Move focus between panes" },
  { keys: "Ctrl+Shift+F", what: "Find in the terminal" },
  { keys: "Ctrl+Shift+B", what: "Show or hide the file browser" },
  { keys: "Ctrl+Shift+R", what: "Search command history (this host or all)" },
  { keys: "Ctrl+Shift+M", what: "Zoom the focused pane / restore the split" },
  { keys: "Ctrl+Shift+↑ / ↓", what: "Jump to the previous / next command in the scrollback" },
  { keys: "Ctrl+Shift+S", what: "Snippets" },
  { keys: "Ctrl+Shift+C / Ctrl+Shift+V", what: "Copy / paste (Ctrl+C copies when text is selected)" },
  { keys: "Ctrl+Shift+A", what: "Ask AI: turns what you typed into a command" },
  { keys: "Ctrl+Space", what: "Show suggestions" },
  { keys: "→ (at end of line)", what: "Accept the grey suggestion" },
  { keys: "Alt+Enter", what: "Apply the suggested fix" },
  { keys: "Ctrl+Click a link", what: "Open it in your browser" },
  { keys: "Ctrl+Click a file or folder", what: "Open it in the editor or file browser (SSH)" },
  { keys: "Drop files on a terminal", what: "Upload them to the shell's folder (SSH) or paste their paths (local)" },
]

export const findRequests = new EventTarget()

function moveFocus(dir: "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown") {
  const app = useApp.getState()
  const tab = app.tabs.find((t) => t.id === app.activeTab)
  if (!tab || tab.panes.length < 2) return
  const els = tab.panes
    .map((id) => ({ id, el: document.querySelector(`[data-pane="${id}"]`) as HTMLElement | null }))
    .filter((x) => x.el)
  const cur = els.find((x) => x.id === tab.focused)
  if (!cur?.el) return
  const a = cur.el.getBoundingClientRect()
  const ax = a.left + a.width / 2
  const ay = a.top + a.height / 2
  let best: { id: string; d: number } | null = null
  for (const x of els) {
    if (x.id === cur.id || !x.el) continue
    const b = x.el.getBoundingClientRect()
    const bx = b.left + b.width / 2
    const by = b.top + b.height / 2
    const dx = bx - ax
    const dy = by - ay
    const ok =
      (dir === "ArrowLeft" && dx < -10) || (dir === "ArrowRight" && dx > 10) || (dir === "ArrowUp" && dy < -10) || (dir === "ArrowDown" && dy > 10)
    if (!ok) continue
    const d = Math.hypot(dx, dy)
    if (!best || d < best.d) best = { id: x.id, d }
  }
  if (best) {
    app.focusPane(tab.id, best.id)
    getSession(app.panes[best.id]?.sessionId)?.focus()
  }
}

/** App-wide shortcuts, caught in the capture phase so the terminal doesn't swallow them. */
export function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const app = useApp.getState()
      const tab = app.tabs.find((t) => t.id === app.activeTab)
      const k = e.key.length === 1 ? e.key.toUpperCase() : e.key
      let handled = true
      if (e.ctrlKey && e.shiftKey && k === "T") app.newTab()
      else if (e.ctrlKey && e.shiftKey && k === "W" && tab) closePane(tab.id, tab.focused)
      else if (e.ctrlKey && k === "Tab" && app.tabs.length > 1) {
        const i = app.tabs.findIndex((t) => t.id === app.activeTab)
        const next = app.tabs[(i + (e.shiftKey ? app.tabs.length - 1 : 1)) % app.tabs.length]
        app.setActiveTab(next.id)
        requestAnimationFrame(() => getSession(app.panes[next.focused]?.sessionId)?.focus())
      } else if (e.ctrlKey && e.shiftKey && k === "D" && tab) splitWith(tab.id, tab.focused, "right", true)
      else if (e.ctrlKey && e.shiftKey && k === "E" && tab) splitWith(tab.id, tab.focused, "down", true)
      else if (e.altKey && !e.ctrlKey && !e.shiftKey && k.startsWith("Arrow") && app.view === "workspace") moveFocus(k as "ArrowLeft")
      else if (e.ctrlKey && !e.altKey && (k === "=" || k === "+" || k === "-" || (k === "0" && !e.shiftKey))) {
        const st = useSettings.getState()
        const size = k === "0" ? 14 : Math.max(8, Math.min(32, st.fontSize + (k === "-" ? -1 : 1)))
        st.set({ fontSize: size })
      } else if (e.ctrlKey && e.shiftKey && (k === "P" || k === "K"))
        import("@/components/command-palette").then((m) => m.openPalette())
      else if (e.ctrlKey && e.shiftKey && k === "A" && tab && app.panes[tab.focused]?.sessionId) {
        const sid = app.panes[tab.focused].sessionId!
        import("@/lib/ai").then((m) => m.aiFromPrompt(sid))
      } else if (e.ctrlKey && e.shiftKey && k === "S") import("@/components/snippets-flyout").then((m) => m.openSnippets())
      else if (e.ctrlKey && e.shiftKey && k === "R" && tab && app.panes[tab.focused]?.sessionId) {
        const sid = app.panes[tab.focused].sessionId!
        import("@/components/history-search").then((m) => m.openHistorySearch(sid))
      } else if (e.ctrlKey && e.shiftKey && k === "M" && tab && tab.panes.length > 1) app.toggleZoom(tab.id, tab.focused)
      else if (e.ctrlKey && e.shiftKey && (k === "ArrowUp" || k === "ArrowDown") && tab && app.view === "workspace" && app.panes[tab.focused]?.sessionId)
        getSession(app.panes[tab.focused].sessionId)?.jumpCommand(k === "ArrowUp" ? -1 : 1)
      else if (e.ctrlKey && e.shiftKey && k === "B") useSettings.getState().set({ filesOpen: !useSettings.getState().filesOpen })
      else if (e.ctrlKey && e.shiftKey && k === "F" && tab) findRequests.dispatchEvent(new CustomEvent("find", { detail: tab.focused }))
      else handled = false
      if (handled) {
        e.preventDefault()
        e.stopPropagation()
      }
    }
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  }, [])
}

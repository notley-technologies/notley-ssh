import { ArrowRight, Command, CornerDownLeft, Palette, Plug, Search, SquareCode, SquareTerminal, Zap } from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import { create } from "zustand"
import { editHost } from "@/components/host-flyout"
import { openConfigImport } from "@/components/import-config"
import { openSessionInfo } from "@/components/session-flyout"
import { openSnippets, sendToTerminals } from "@/components/snippets-flyout"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { closePane, connectHost, localShells, openLocal, quickConnect, splitWith } from "@/lib/actions"
import { api, parseTarget, type ShellInfo, type Snippet } from "@/lib/api"
import { getSession, useSessions } from "@/lib/session"
import { useSettings } from "@/lib/settings"
import { findRequests } from "@/lib/shortcuts"
import { useApp, type View } from "@/lib/store"
import { cn } from "@/lib/utils"

type Item = { id: string; group: string; label: string; hint?: string; keywords?: string; icon: typeof Plug; run: () => void }

const usePalette = create<{ open: boolean }>(() => ({ open: false }))
export const openPalette = () => usePalette.setState({ open: true })

function focusedTab() {
  const app = useApp.getState()
  return app.tabs.find((t) => t.id === app.activeTab)
}

function focusedSession() {
  const tab = focusedTab()
  return tab ? getSession(useApp.getState().panes[tab.focused]?.sessionId) : undefined
}

function buildItems(shells: ShellInfo[], snippets: Snippet[], query: string): Item[] {
  const app = useApp.getState()
  const s = useSettings.getState()
  const items: Item[] = []
  const go = (view: View) => () => app.setView(view)

  // Typing an address offers to connect to it.
  const target = query.includes("@") || /:\d+$/.test(query) ? parseTarget(query) : null
  if (target)
    items.push({ id: "quick", group: "Connect", label: `Connect to ${query.trim()}`, icon: Zap, run: () => quickConnect(query) })

  for (const h of app.hosts)
    items.push({
      id: `host:${h.id}`,
      group: "Hosts",
      label: h.name,
      hint: `${h.username ? h.username + "@" : ""}${h.address}${h.port !== 22 ? ":" + h.port : ""}`,
      keywords: `${h.group} ${h.address} connect ssh`,
      icon: Plug,
      run: () => connectHost(h),
    })
  for (const m of Object.values(useSessions.getState().meta))
    items.push({
      id: `session:${m.id}`,
      group: "Open sessions",
      label: `Go to ${m.target.name}`,
      hint: m.status,
      keywords: "switch tab session",
      icon: ArrowRight,
      run: () => {
        const found = app.findPaneBySession(m.id)
        if (!found) return
        app.setActiveTab(found.tab.id)
        app.focusPane(found.tab.id, found.pane.id)
        requestAnimationFrame(() => getSession(m.id)?.focus())
      },
    })
  for (const sh of shells)
    items.push({ id: `shell:${sh.id}`, group: "Local shells", label: `New ${sh.name}`, keywords: "local terminal shell", icon: SquareTerminal, run: () => openLocal(sh, "tab") })
  for (const sn of snippets)
    items.push({ id: `snippet:${sn.id}`, group: "Snippets", label: sn.name, hint: sn.command.split("\n")[0], keywords: "snippet send", icon: SquareCode, run: () => sendToTerminals(sn.command.replace(/\r?\n/g, "\r") + (sn.run ? "\r" : "")) })
  for (const t of s.allThemes())
    items.push({ id: `theme:${t.id}`, group: "Themes", label: `Theme: ${t.name}`, hint: t.id === s.themeId ? "current" : undefined, keywords: "color appearance", icon: Palette, run: () => s.set({ themeId: t.id }) })

  const tab = focusedTab()
  const session = focusedSession()
  const actions: [string, string, () => void, string?][] = [
    ["New tab", "Ctrl+Shift+T", () => app.newTab()],
    ["New host…", "", () => editHost(), "add create server"],
    ["Import hosts from ~/.ssh/config", "", openConfigImport, "openssh config"],
    ["Snippets", "Ctrl+Shift+S", openSnippets],
    [s.filesOpen ? "Hide the file browser" : "Show the file browser", "Ctrl+Shift+B", () => s.set({ filesOpen: !s.filesOpen }), "sftp files"],
    [s.sidebarOpen ? "Hide the hosts sidebar" : "Show the hosts sidebar", "", () => s.set({ sidebarOpen: !s.sidebarOpen })],
    ["Zoom in", "Ctrl+=", () => s.set({ fontSize: Math.min(32, s.fontSize + 1) }), "font bigger"],
    ["Zoom out", "Ctrl+-", () => s.set({ fontSize: Math.max(8, s.fontSize - 1) }), "font smaller"],
    ["Reset zoom", "Ctrl+0", () => s.set({ fontSize: 14 }), "font"],
    ["Run a command on many hosts", "", go("fleet"), "fleet multi exec parallel ansible"],
    ["Replay a recording…", "", () => import("@tauri-apps/plugin-dialog").then(async (d) => { const p = await d.open({ title: "Open a recording", filters: [{ name: "asciinema recording", extensions: ["cast"] }] }); if (typeof p === "string") app.openPlayer(p) }), "asciinema cast play video"],
    ["SSH keys", "", go("keys"), "generate import"],
    ["Vault", "", go("vault"), "passwords credentials backup"],
    ["Appearance", "", go("appearance"), "theme font"],
    ["Settings", "", go("settings"), "preferences"],
    ["Lock the vault", "", () => api.vaultLock().finally(() => app.locked()), "secure"],
  ]
  if (tab) {
    actions.push(
      ["Split right", "Ctrl+Shift+D", () => splitWith(tab.id, tab.focused, "right", true)],
      ["Split down", "Ctrl+Shift+E", () => splitWith(tab.id, tab.focused, "down", true)],
      ["Close pane", "Ctrl+Shift+W", () => closePane(tab.id, tab.focused)],
      ["Find in terminal", "Ctrl+Shift+F", () => findRequests.dispatchEvent(new CustomEvent("find", { detail: tab.focused })), "search"]
    )
    if (tab.panes.length > 1) actions.push([tab.broadcast ? "Stop broadcasting" : "Broadcast to all panes in this tab", "", () => app.setBroadcast(tab.id, !tab.broadcast), "multi exec"])
  }
  if (session && s.aiEnabled) {
    const sid = session.id
    actions.push(
      ["Ask AI for a command", "Ctrl+Shift+A", () => import("@/lib/ai").then((m) => m.openAi(sid, "command")), "assistant llm gpt claude gemini"],
      ["Explain the last command with AI", "", () => import("@/lib/ai").then((m) => m.explainLast(sid)), "assistant error why failed"]
    )
  }
  if (session) {
    if (session.meta?.status !== "connected") actions.push(["Reconnect", "", () => session.connect()])
    if (!session.isLocal) actions.push(["Connection details and port forwards", "", () => openSessionInfo(session.id), "forward tunnel socks pq"])
    if (session.meta?.logPath) actions.push(["Stop recording", "", () => session.stopLog(), "log"])
    actions.push(["Clear scrollback", "", () => session.term.clear()])
  }
  for (const [label, hint, run, keywords] of actions) items.push({ id: `action:${label}`, group: "Actions", label, hint: hint || undefined, keywords, icon: Command, run })
  return items
}

function score(item: Item, words: string[]): number {
  if (!words.length) return 1
  const label = item.label.toLowerCase()
  const hay = `${label} ${item.hint ?? ""} ${item.keywords ?? ""} ${item.group}`.toLowerCase()
  let s = 0
  for (const w of words) {
    if (!hay.includes(w)) return 0
    s += label.startsWith(w) ? 4 : label.includes(` ${w}`) ? 3 : label.includes(w) ? 2 : 1
  }
  return s
}

const GROUP_ORDER = ["Connect", "Open sessions", "Hosts", "Actions", "Local shells", "Snippets", "Themes"]

/** Everything in one search box. A left fly-out, not a modal. */
export function CommandPalette() {
  const { open } = usePalette()
  const [q, setQ] = useState("")
  const [index, setIndex] = useState(0)
  const [shells, setShells] = useState<ShellInfo[]>([])
  const [snippets, setSnippets] = useState<Snippet[]>([])
  const list = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    setQ("")
    setIndex(0)
    localShells().then(setShells)
    api.snippetList().then(setSnippets).catch(() => {})
  }, [open])

  const results = useMemo(() => {
    if (!open) return []
    const words = q.toLowerCase().split(/\s+/).filter(Boolean)
    const scored = buildItems(shells, snippets, q)
      .map((item) => ({ item, s: score(item, words) }))
      .filter((x) => x.s > 0)
    if (words.length) scored.sort((a, b) => b.s - a.s)
    else scored.sort((a, b) => GROUP_ORDER.indexOf(a.item.group) - GROUP_ORDER.indexOf(b.item.group))
    return scored.slice(0, 80).map((x) => x.item)
  }, [open, q, shells, snippets])

  useEffect(() => setIndex(0), [q])
  useEffect(() => {
    list.current?.querySelector(`[data-index="${index}"]`)?.scrollIntoView({ block: "nearest" })
  }, [index])

  const run = (item: Item | undefined) => {
    if (!item) return
    usePalette.setState({ open: false })
    // Let the fly-out close (and return focus) before acting.
    window.setTimeout(item.run, 60)
  }

  let lastGroup = ""
  return (
    <Sheet open={open} onOpenChange={(o) => usePalette.setState({ open: o })}>
      <SheetContent side="left" className="w-[460px] gap-0 sm:max-w-[460px]" showCloseButton={false}>
        <SheetHeader className="sr-only">
          <SheetTitle>Command palette</SheetTitle>
          <SheetDescription>Search hosts, sessions, snippets, themes and actions</SheetDescription>
        </SheetHeader>
        <div className="flex items-center gap-2 border-b px-3">
          <Search className="size-4 text-muted-foreground" />
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault()
                setIndex((i) => Math.min(results.length - 1, i + 1))
              } else if (e.key === "ArrowUp") {
                e.preventDefault()
                setIndex((i) => Math.max(0, i - 1))
              } else if (e.key === "Enter") {
                e.preventDefault()
                run(results[index])
              }
            }}
            placeholder="Search, or type user@host to connect"
            className="h-12 flex-1 bg-transparent text-sm outline-none"
            spellCheck={false}
          />
        </div>
        <div ref={list} className="flex-1 overflow-y-auto p-1.5">
          {results.length === 0 && <p className="p-6 text-center text-sm text-muted-foreground">Nothing matches.</p>}
          {results.map((item, i) => {
            const header = item.group !== lastGroup ? item.group : null
            lastGroup = item.group
            return (
              <div key={item.id}>
                {header && <div className="px-2 pt-2 pb-1 text-xs font-medium text-muted-foreground">{header}</div>}
                <button
                  data-index={i}
                  onMouseMove={() => i !== index && setIndex(i)}
                  onClick={() => run(item)}
                  className={cn("flex w-full items-center gap-2.5 rounded-sm px-2 py-1.5 text-left text-sm", i === index && "bg-muted")}
                >
                  <item.icon className="size-4 shrink-0 text-muted-foreground" />
                  <span className="truncate">{item.label}</span>
                  {item.hint && <span className="ml-auto shrink-0 truncate pl-3 font-mono text-xs text-muted-foreground">{item.hint}</span>}
                  {i === index && <CornerDownLeft className={cn("size-3.5 shrink-0 text-muted-foreground", !item.hint && "ml-auto")} />}
                </button>
              </div>
            )
          })}
        </div>
        <div className="border-t px-3 py-1.5 text-xs text-muted-foreground">↑↓ to choose · Enter to run · Esc to close</div>
      </SheetContent>
    </Sheet>
  )
}

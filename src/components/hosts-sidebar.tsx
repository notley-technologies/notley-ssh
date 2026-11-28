import { ChevronRight, Copy, FileInput, FolderClosed, Pencil, Plug, Plus, Search, SplitSquareHorizontal, SquarePlus, Trash2, Zap } from "lucide-react"
import { useMemo, useState } from "react"
import { toast } from "sonner"
import { editHost } from "@/components/host-flyout"
import { openConfigImport } from "@/components/import-config"
import { StatusDot } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import { Input } from "@/components/ui/input"
import { ScrollArea } from "@/components/ui/scroll-area"
import { connectHost, quickConnect } from "@/lib/actions"
import { api, type Host } from "@/lib/api"
import { getSession, useSessions } from "@/lib/session"
import { usePingLoop, usePings } from "@/lib/ping"
import { useSettings } from "@/lib/settings"
import { useApp } from "@/lib/store"
import { cn } from "@/lib/utils"

export function HostsSidebar() {
  const hosts = useApp((s) => s.hosts)
  const [q, setQ] = useState("")
  const [quick, setQuick] = useState("")
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  usePingLoop(hosts, useSettings((s) => s.pingHosts))

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return hosts
      .filter((h) => !needle || [h.name, h.address, h.username, h.group].some((x) => x?.toLowerCase().includes(needle)))
      .sort((a, b) => a.name.localeCompare(b.name))
  }, [hosts, q])

  const groups = useMemo(() => {
    const m = new Map<string, Host[]>()
    for (const h of filtered) {
      const g = h.group || ""
      m.set(g, [...(m.get(g) ?? []), h])
    }
    return [...m.entries()].sort(([a], [b]) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b)))
  }, [filtered])

  const recent = useMemo(
    () =>
      [...hosts]
        .filter((h) => h.lastUsed)
        .sort((a, b) => (b.lastUsed ?? 0) - (a.lastUsed ?? 0))
        .slice(0, 3),
    [hosts]
  )

  return (
    <div className="flex h-full flex-col bg-sidebar">
      <div className="space-y-2 border-b p-2">
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (quickConnect(quick)) setQuick("")
          }}
          className="relative"
        >
          <Zap className="absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-signal-text" />
          <Input
            value={quick}
            onChange={(e) => setQuick(e.target.value)}
            placeholder="Quick connect: user@host:port"
            className="h-8 pl-7 font-mono text-xs"
            spellCheck={false}
            autoComplete="off"
          />
        </form>
        <div className="flex gap-1.5">
          <div className="relative flex-1">
            <Search className="absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search hosts" className="h-8 pl-7 text-xs" />
          </div>
          <Button size="icon" variant="outline" className="size-8" onClick={openConfigImport} aria-label="Import from ~/.ssh/config" title="Import from ~/.ssh/config">
            <FileInput />
          </Button>
          <Button size="icon" variant="outline" className="size-8" onClick={() => editHost()} aria-label="New host">
            <Plus />
          </Button>
        </div>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <div className="p-1.5">
          <ActiveSessions />
          {!q && recent.length > 0 && hosts.length > 5 && (
            <Section title="Recent">
              {recent.map((h) => (
                <HostRow key={"r" + h.id} host={h} />
              ))}
            </Section>
          )}
          {groups.map(([g, list]) => (
            <div key={g || "_"} className="mb-1">
              {(g || groups.length > 1) && (
                <button
                  className="flex w-full items-center gap-1.5 rounded-sm px-1.5 py-1 text-xs font-medium text-muted-foreground hover:text-foreground"
                  onClick={() => setCollapsed((c) => ({ ...c, [g]: !c[g] }))}
                >
                  <ChevronRight className={cn("size-3 transition-transform", !collapsed[g] && "rotate-90")} />
                  <FolderClosed className="size-3.5" />
                  {g || "Ungrouped"}
                  <span className="ml-auto font-mono text-xs">{list.length}</span>
                </button>
              )}
              {!collapsed[g] && list.map((h) => <HostRow key={h.id} host={h} indent={!!(g || groups.length > 1)} />)}
            </div>
          ))}
          {hosts.length === 0 && (
            <div className="px-3 py-8 text-center text-xs text-muted-foreground">
              <p className="mb-3">No saved hosts yet.</p>
              <div className="flex flex-col items-center gap-2">
                <Button size="sm" variant="outline" onClick={() => editHost()}>
                  <Plus /> Add a host
                </Button>
                <Button size="sm" variant="ghost" onClick={openConfigImport}>
                  <FileInput /> Import from ~/.ssh/config
                </Button>
              </div>
            </div>
          )}
        </div>
      </ScrollArea>
    </div>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mb-2">
      <div className="px-1.5 py-1 text-xs font-medium text-muted-foreground">{title}</div>
      {children}
    </div>
  )
}

function ActiveSessions() {
  const meta = useSessions((s) => s.meta)
  const list = Object.values(meta)
  if (!list.length) return null
  return (
    <Section title="Open sessions">
      {list.map((m) => (
        <button
          key={m.id}
          onClick={() => {
            const app = useApp.getState()
            const found = app.findPaneBySession(m.id)
            if (!found) return
            app.setActiveTab(found.tab.id)
            app.focusPane(found.tab.id, found.pane.id)
            requestAnimationFrame(() => getSession(m.id)?.focus())
          }}
          className="flex w-full items-center gap-2 rounded-sm px-2 py-1 text-left text-sm hover:bg-sidebar-accent"
        >
          <StatusDot status={m.status} color={m.target.color} />
          <span className="truncate">{m.target.name}</span>
          <span className="ml-auto truncate font-mono text-xs text-muted-foreground">{m.status === "connected" ? "" : m.status}</span>
        </button>
      ))}
    </Section>
  )
}

function Reachability({ host }: { host: Host }) {
  const p = usePings((s) => s.pings[host.id])
  if (host.jumpHostId) return <span className="font-mono text-xs text-muted-foreground/70" title="Reached through a jump host">via jump</span>
  if (!p) return null
  const color = p.ms == null ? "bg-destructive" : p.ms < 80 ? "bg-success" : p.ms < 250 ? "bg-signal" : "bg-destructive/70"
  return (
    <span className="flex shrink-0 items-center gap-1 font-mono text-xs text-muted-foreground" title={p.ms == null ? "Not reachable on its SSH port" : `Port ${host.port} answered in ${p.ms} ms`}>
      {p.ms != null && <span className="group-hover:hidden">{p.ms}ms</span>}
      <span className={cn("size-1.5 rounded-full", color)} />
    </span>
  )
}

function HostRow({ host, indent }: { host: Host; indent?: boolean }) {
  const [confirm, setConfirm] = useState(false)
  return (
    <ContextMenu onOpenChange={(o) => !o && setConfirm(false)}>
      <ContextMenuTrigger asChild>
        <button
          onDoubleClick={() => connectHost(host)}
          onKeyDown={(e) => e.key === "Enter" && connectHost(host)}
          className={cn(
            "group flex w-full items-center gap-2 rounded-sm px-2 py-1 text-left hover:bg-sidebar-accent focus-visible:bg-sidebar-accent focus-visible:outline-none",
            indent && "pl-6"
          )}
          title="Double-click to connect"
        >
          <span
            className="size-2 shrink-0 rounded-full"
            style={{ backgroundColor: host.color || "color-mix(in oklab, var(--muted-foreground) 40%, transparent)" }}
          />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 truncate text-sm">
              <span className="truncate">{host.name}</span>
              {host.production && <span className="shrink-0 rounded-sm bg-destructive px-1 text-xs leading-4 font-semibold text-white">PROD</span>}
            </div>
            <div className="truncate font-mono text-xs text-muted-foreground">
              {host.username ? `${host.username}@` : ""}
              {host.address}
              {host.port !== 22 ? `:${host.port}` : ""}
            </div>
          </div>
          <Reachability host={host} />
          <span
            role="button"
            onClick={(e) => {
              e.stopPropagation()
              connectHost(host)
            }}
            className="grid size-6 place-items-center rounded-sm text-muted-foreground opacity-0 group-hover:opacity-100 hover:bg-background hover:text-foreground"
            aria-label="Connect"
          >
            <Plug className="size-3.5" />
          </span>
        </button>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-52">
        <ContextMenuItem onClick={() => connectHost(host)}>
          <Plug /> Connect
        </ContextMenuItem>
        <ContextMenuItem onClick={() => connectHost(host, "tab")}>
          <SquarePlus /> Connect in a new tab
        </ContextMenuItem>
        <ContextMenuItem
          onClick={() => {
            const app = useApp.getState()
            const tab = app.tabs.find((t) => t.id === app.activeTab)
            if (!tab) return connectHost(host, "tab")
            const pane = app.splitPane(tab.id, tab.focused, "right")
            if (!pane) return toast("A tab holds up to four panes")
            connectHost(host, { pane })
          }}
        >
          <SplitSquareHorizontal /> Connect in a split
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onClick={() => editHost(host)}>
          <Pencil /> Edit
        </ContextMenuItem>
        <ContextMenuItem onClick={() => editHost({ ...host, id: "", name: `${host.name} copy` })}>
          <Copy /> Duplicate
        </ContextMenuItem>
        <ContextMenuItem
          variant="destructive"
          onSelect={async (e) => {
            if (!confirm) {
              e.preventDefault()
              setConfirm(true)
              return
            }
            await api.hostDelete(host.id)
            await useApp.getState().refreshHosts()
          }}
        >
          <Trash2 /> {confirm ? "Click again to delete" : "Delete"}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

import { Columns2, Columns3, FileText, Film, FolderTree, LayoutGrid, PanelLeft, Radio, ShieldAlert, SquareCode, SquareTerminal, PanelsRightBottom, Plus, Rows2, Square, X } from "lucide-react"
import { Fragment, useRef, useState } from "react"
import { FilesPanel } from "@/components/file-browser"
import { openSnippets } from "@/components/snippets-flyout"
import { HostsSidebar } from "@/components/hosts-sidebar"
import { PaneView } from "@/components/pane"
import { Welcome } from "@/components/welcome"
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { closeTab, connectHost, openLocal } from "@/lib/actions"
import { useShells } from "@/lib/use-shells"
import { Button } from "@/components/ui/button"
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { getSession, useSessions } from "@/lib/session"
import { useSettings } from "@/lib/settings"
import { LAYOUT_LABELS, useApp, type LayoutId, type Tab } from "@/lib/store"
import { cn } from "@/lib/utils"
import { StatusDot } from "./status-dot"

const LAYOUT_ICONS: Record<LayoutId, typeof Square> = {
  single: Square,
  cols: Columns2,
  rows: Rows2,
  "main-stack": PanelsRightBottom,
  cols3: Columns3,
  grid: LayoutGrid,
}

export function Workspace() {
  const sidebarOpen = useSettings((s) => s.sidebarOpen)
  const filesOpen = useSettings((s) => s.filesOpen)
  const focusedSession = useApp((s) => {
    const tab = s.tabs.find((t) => t.id === s.activeTab)
    return tab ? (s.panes[tab.focused]?.sessionId ?? null) : null
  })
  return (
    <ResizablePanelGroup orientation="horizontal" className="h-full">
      {sidebarOpen && (
        <>
          <ResizablePanel id="sidebar" defaultSize={264} minSize={200} maxSize={480}>
            <HostsSidebar />
          </ResizablePanel>
          <ResizableHandle />
        </>
      )}
      <ResizablePanel id="main" minSize={320}>
        <div className="flex h-full min-w-0 flex-col">
          <TabBar />
          <TabBodies />
        </div>
      </ResizablePanel>
      {filesOpen && (
        <>
          <ResizableHandle />
          <ResizablePanel id="files" defaultSize={380} minSize={260} maxSize={900}>
            <FilesPanel sessionId={focusedSession} />
          </ResizablePanel>
        </>
      )}
    </ResizablePanelGroup>
  )
}

function TabTitle({ tab }: { tab: Tab }) {
  const sessionId = useApp((s) => s.panes[tab.focused]?.sessionId)
  const editor = useApp((s) => s.panes[tab.focused]?.editor)
  const player = useApp((s) => s.panes[tab.focused]?.player)
  const meta = useSessions((s) => (sessionId ? s.meta[sessionId] : undefined))
  const count = tab.panes.length
  if (player)
    return (
      <>
        <Film className="size-3.5 shrink-0" />
        <span className="truncate">{tab.title || player.path.split(/[\\/]/).pop()}</span>
      </>
    )
  if (editor)
    return (
      <>
        <FileText className="size-3.5 shrink-0" />
        <span className="truncate">{tab.title || editor.path.split("/").pop()}</span>
        {count > 1 && <span className="font-mono text-xs text-muted-foreground">+{count - 1}</span>}
      </>
    )
  return (
    <>
      {meta?.target.production && <span className="absolute inset-x-0 bottom-0 h-0.5 bg-destructive" title="Production" />}
      {meta ? <StatusDot status={meta.status} color={meta.target.color} /> : <span className="size-2 rounded-full border" />}
      <span className="truncate">{tab.title || (meta ? meta.target.name : "New tab")}</span>
      {count > 1 && <span className="font-mono text-xs text-muted-foreground">+{count - 1}</span>}
    </>
  )
}

/** Tabs: click to switch, drag to reorder, double-click to rename, middle-click to close. */
function TabStrip() {
  const tabs = useApp((s) => s.tabs)
  const active = useApp((s) => s.activeTab)
  const strip = useRef<HTMLDivElement>(null)
  const drag = useRef<{ id: string; x: number; moved: boolean } | null>(null)
  const [dropAt, setDropAt] = useState<number | null>(null)
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null)

  const indexAt = (x: number) => {
    const els = [...(strip.current?.querySelectorAll<HTMLElement>("[data-tab]") ?? [])]
    const i = els.findIndex((el) => {
      const r = el.getBoundingClientRect()
      return x < r.left + r.width / 2
    })
    return i < 0 ? els.length : i
  }
  const activate = (t: Tab) => {
    useApp.getState().setActiveTab(t.id)
    requestAnimationFrame(() => getSession(useApp.getState().panes[t.focused]?.sessionId)?.focus())
  }
  const commitRename = () => {
    if (renaming) useApp.getState().renameTab(renaming.id, renaming.value.trim())
    setRenaming(null)
  }

  return (
    <div ref={strip} className="relative flex min-w-0 flex-1 items-stretch overflow-x-auto [scrollbar-width:none]">
      {tabs.map((t, i) => (
        <div
          key={t.id}
          data-tab
          role="tab"
          aria-selected={t.id === active}
          onPointerDown={(e) => {
            if (e.button !== 0 || renaming?.id === t.id || (e.target as HTMLElement).closest("button")) return
            drag.current = { id: t.id, x: e.clientX, moved: false }
            e.currentTarget.setPointerCapture(e.pointerId)
          }}
          onPointerMove={(e) => {
            const d = drag.current
            if (!d || d.id !== t.id) return
            if (!d.moved && Math.abs(e.clientX - d.x) < 6) return
            d.moved = true
            setDropAt(indexAt(e.clientX))
          }}
          onPointerUp={(e) => {
            const d = drag.current
            drag.current = null
            if (!d || d.id !== t.id) return
            if (d.moved) {
              const to = indexAt(e.clientX)
              useApp.getState().moveTab(i, to > i ? to - 1 : to)
              setDropAt(null)
            } else activate(t)
          }}
          onPointerCancel={() => {
            drag.current = null
            setDropAt(null)
          }}
          onMouseDown={(e) => {
            if (e.button === 1) {
              e.preventDefault()
              closeTab(t.id)
            }
          }}
          onDoubleClick={() => setRenaming({ id: t.id, value: t.title ?? "" })}
          className={cn(
            "group relative flex max-w-52 min-w-28 cursor-pointer items-center gap-2 border-r px-3 text-sm text-muted-foreground select-none hover:text-foreground",
            t.id === active && "bg-background text-foreground"
          )}
        >
          {t.id === active && <span className="absolute inset-x-0 top-0 h-0.5 bg-signal" />}
          {dropAt === i && <span className="absolute inset-y-1 -left-px w-0.5 bg-signal" />}
          {renaming?.id === t.id ? (
            <input
              autoFocus
              value={renaming.value}
              placeholder="Tab name"
              onChange={(e) => setRenaming({ ...renaming, value: e.target.value })}
              onBlur={commitRename}
              onKeyDown={(e) => {
                if (e.key === "Enter") commitRename()
                if (e.key === "Escape") setRenaming(null)
              }}
              className="h-6 min-w-0 flex-1 rounded-sm bg-card px-1 text-sm outline-none ring-1 ring-ring/50"
            />
          ) : (
            <TabTitle tab={t} />
          )}
          <button
            aria-label="Close tab"
            onClick={(e) => {
              e.stopPropagation()
              closeTab(t.id)
            }}
            className="ml-auto grid size-4 shrink-0 place-items-center rounded-sm opacity-0 group-hover:opacity-100 hover:bg-muted aria-selected:opacity-100"
          >
            <X className="size-3" />
          </button>
        </div>
      ))}
      {dropAt === tabs.length && <span className="relative w-0.5 shrink-0 bg-signal" />}
      <NewTabMenu />
    </div>
  )
}

function NewTabMenu() {
  const shells = useShells()
  const hosts = useApp((s) => s.hosts)
  const recent = [...hosts].filter((h) => h.lastUsed).sort((a, b) => (b.lastUsed ?? 0) - (a.lastUsed ?? 0)).slice(0, 5)
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <button className="grid w-9 shrink-0 place-items-center text-muted-foreground hover:text-foreground" aria-label="New tab">
              <Plus className="size-4" />
            </button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>New tab</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="start" className="w-60">
        <DropdownMenuItem onClick={() => useApp.getState().newTab()}>
          <Plus /> Empty tab <span className="ml-auto text-xs text-muted-foreground">Ctrl+Shift+T</span>
        </DropdownMenuItem>
        {shells.length > 0 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-xs text-muted-foreground">This computer</DropdownMenuLabel>
            {shells.map((sh) => (
              <DropdownMenuItem key={sh.id} onClick={() => openLocal(sh, "tab")}>
                <SquareTerminal /> {sh.name}
              </DropdownMenuItem>
            ))}
          </>
        )}
        {recent.length > 0 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-xs text-muted-foreground">Recent hosts</DropdownMenuLabel>
            {recent.map((h) => (
              <DropdownMenuItem key={h.id} onClick={() => connectHost(h, "tab")}>
                <span className="size-2 rounded-full" style={{ backgroundColor: h.color || "var(--muted-foreground)" }} /> {h.name}
              </DropdownMenuItem>
            ))}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function TabBar() {
  const tabs = useApp((s) => s.tabs)
  const active = useApp((s) => s.activeTab)
  const activeTab = tabs.find((t) => t.id === active)
  const sidebarOpen = useSettings((s) => s.sidebarOpen)
  return (
    <div className="flex h-9 shrink-0 items-stretch border-b bg-sidebar">
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            className="grid w-9 shrink-0 place-items-center text-muted-foreground hover:text-foreground"
            onClick={() => useSettings.getState().set({ sidebarOpen: !sidebarOpen })}
            aria-label="Toggle hosts"
          >
            <PanelLeft className="size-4" />
          </button>
        </TooltipTrigger>
        <TooltipContent>{sidebarOpen ? "Hide hosts" : "Show hosts"}</TooltipContent>
      </Tooltip>
      <TabStrip />

      <div className="flex shrink-0 items-center gap-0.5 px-2">
        {activeTab && activeTab.panes.length > 1 && <BroadcastToggle tab={activeTab} />}
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              aria-label="Snippets"
              onClick={openSnippets}
              className="flex h-7 items-center gap-1.5 rounded-sm px-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <SquareCode className="size-4" /> Snippets
            </button>
          </TooltipTrigger>
          <TooltipContent>Saved commands (Ctrl+Shift+S)</TooltipContent>
        </Tooltip>
        <FilesToggle />
      </div>
      {activeTab && (
        <div className="flex shrink-0 items-center gap-0.5 border-l px-2">
          {(Object.keys(LAYOUT_ICONS) as LayoutId[]).map((l) => {
            const Icon = LAYOUT_ICONS[l]
            return (
              <Tooltip key={l}>
                <TooltipTrigger asChild>
                  <button
                    aria-label={LAYOUT_LABELS[l]}
                    onClick={() => useApp.getState().setLayout(activeTab.id, l)}
                    className={cn(
                      "grid size-7 place-items-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground",
                      activeTab.layout === l && "bg-muted text-foreground"
                    )}
                  >
                    <Icon className="size-4" />
                  </button>
                </TooltipTrigger>
                <TooltipContent>{LAYOUT_LABELS[l]}</TooltipContent>
              </Tooltip>
            )
          })}
        </div>
      )}
    </div>
  )
}

/** Broadcast typing to every pane; asks first when production hosts are in the tab. */
function BroadcastToggle({ tab }: { tab: Tab }) {
  const [asking, setAsking] = useState(false)
  const prodNames = useSessions((s) =>
    tab.panes
      .map((p) => useApp.getState().panes[p]?.sessionId)
      .map((id) => (id ? s.meta[id]?.target : undefined))
      .filter((t) => t?.production)
      .map((t) => t!.name)
      .join(", ")
  )
  const toggle = () => {
    if (!tab.broadcast && prodNames) return setAsking(true)
    useApp.getState().setBroadcast(tab.id, !tab.broadcast)
  }
  return (
    <Popover open={asking} onOpenChange={setAsking}>
      <Tooltip>
        <PopoverAnchor asChild>
          <TooltipTrigger asChild>
            <button
              aria-label="Broadcast input"
              aria-pressed={!!tab.broadcast}
              onClick={toggle}
              className={cn(
                "flex h-7 items-center gap-1.5 rounded-sm px-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground",
                tab.broadcast && "bg-signal-subtle text-signal-text hover:bg-signal-subtle"
              )}
            >
              <Radio className="size-4" /> Broadcast
            </button>
          </TooltipTrigger>
        </PopoverAnchor>
        <TooltipContent>Type into every terminal in this tab at once</TooltipContent>
      </Tooltip>
      <PopoverContent align="end" className="w-72 p-3 text-sm">
        <div className="mb-1 flex items-center gap-2 font-medium">
          <ShieldAlert className="size-4 text-destructive" /> Broadcast to production?
        </div>
        <p className="mb-3 text-xs text-muted-foreground">Everything you type will also go to {prodNames}.</p>
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="ghost" onClick={() => setAsking(false)}>
            Cancel
          </Button>
          <Button
            size="sm"
            variant="destructive"
            onClick={() => {
              useApp.getState().setBroadcast(tab.id, true)
              setAsking(false)
            }}
          >
            Broadcast anyway
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}

function FilesToggle() {
  const open = useSettings((s) => s.filesOpen)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          aria-label="Files"
          aria-pressed={open}
          onClick={() => useSettings.getState().set({ filesOpen: !open })}
          className={cn(
            "flex h-7 items-center gap-1.5 rounded-sm px-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground",
            open && "bg-muted text-foreground"
          )}
        >
          <FolderTree className="size-4" /> Files
        </button>
      </TooltipTrigger>
      <TooltipContent>Browse the focused session's files over SFTP (Ctrl+Shift+B)</TooltipContent>
    </Tooltip>
  )
}

function TabBodies() {
  const tabs = useApp((s) => s.tabs)
  const active = useApp((s) => s.activeTab)
  if (!tabs.length) return <Welcome />
  return (
    <div className="relative min-h-0 flex-1">
      {tabs.map((t) => (
        <div key={t.id} className={cn("absolute inset-0", t.id !== active && "invisible")}>
          <TabLayout tab={t} />
        </div>
      ))}
    </div>
  )
}

function P({ tab, i }: { tab: Tab; i: number }) {
  const id = tab.panes[i]
  return id ? <PaneView tabId={tab.id} paneId={id} /> : null
}

function H({ children, id }: { children: React.ReactNode; id: string }) {
  return (
    <ResizablePanelGroup key={id} orientation="horizontal" id={id}>
      {children}
    </ResizablePanelGroup>
  )
}

function V({ children, id }: { children: React.ReactNode; id: string }) {
  return (
    <ResizablePanelGroup key={id} orientation="vertical" id={id}>
      {children}
    </ResizablePanelGroup>
  )
}

/** Renders the panes of a tab in its layout. Keys include the layout so sizes reset when it changes. */
function TabLayout({ tab }: { tab: Tab }) {
  const k = `${tab.layout}-${tab.panes.join()}`
  const panel = (i: number) => (
    <ResizablePanel id={tab.panes[i]} minSize={120}>
      <P tab={tab} i={i} />
    </ResizablePanel>
  )
  if (tab.zoomed && tab.panes.includes(tab.zoomed)) return <PaneView tabId={tab.id} paneId={tab.zoomed} />
  switch (tab.layout) {
    case "single":
      return <P tab={tab} i={0} />
    case "cols":
    case "cols3":
      return (
        <H id={k}>
          {tab.panes.map((_, i) => (
            <Fragment key={tab.panes[i]}>
              {i > 0 && <ResizableHandle />}
              {panel(i)}
            </Fragment>
          ))}
        </H>
      )
    case "rows":
      return (
        <V id={k}>
          {panel(0)}
          <ResizableHandle />
          {panel(1)}
        </V>
      )
    case "main-stack":
      return (
        <H id={k}>
          <ResizablePanel id={`${k}-main`} defaultSize="58" minSize={160}>
            <P tab={tab} i={0} />
          </ResizablePanel>
          <ResizableHandle />
          <ResizablePanel id={`${k}-stack`} minSize={160}>
            <V id={`${k}-v`}>
              {panel(1)}
              <ResizableHandle />
              {panel(2)}
            </V>
          </ResizablePanel>
        </H>
      )
    case "grid":
      return (
        <V id={k}>
          <ResizablePanel id={`${k}-top`} minSize={100}>
            <H id={`${k}-h1`}>
              {panel(0)}
              <ResizableHandle />
              {panel(1)}
            </H>
          </ResizablePanel>
          <ResizableHandle />
          <ResizablePanel id={`${k}-bottom`} minSize={100}>
            <H id={`${k}-h2`}>
              {panel(2)}
              <ResizableHandle />
              {panel(3)}
            </H>
          </ResizablePanel>
        </V>
      )
  }
}

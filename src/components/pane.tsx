import { toast } from "sonner"
import { ArrowRightLeft, ArrowUpRight, Bell, Circle, CircleStop, Globe, History, KeyRound, Layers, Maximize2, Minimize2, PowerOff, Upload, Video, Columns2, Copy, Info, MoreHorizontal, Radio, RotateCw, Rows2, ShieldCheck, X } from "lucide-react"
import { save as saveDialog } from "@tauri-apps/plugin-dialog"
import { getCurrentWebview } from "@tauri-apps/api/webview"
import { useEffect, useRef, useState } from "react"
import { InstallKey, openInstallKey } from "@/components/install-key"
import { AiPanel } from "@/components/ai-panel"
import { AssistBar } from "@/components/assist-bar"
import { EditorView } from "@/components/editor"
import { PlayerView } from "@/components/player"
import { HistorySearch, openHistorySearch } from "@/components/history-search"
import { WatchBar, editWatch } from "@/components/watch-bar"
import { openSessionInfo } from "@/components/session-flyout"
import { StatsBar } from "@/components/stats-bar"
import { FindBar } from "@/components/find-bar"
import { Launcher } from "@/components/launcher"
import { PromptOverlay } from "@/components/prompt-overlay"
import { StatusDot } from "@/components/status-dot"
import { SuggestOverlay } from "@/components/suggest-overlay"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { closePane, duplicateSession, splitWith } from "@/lib/actions"
import { copyText } from "@/lib/clipboard"
import { errorMessage } from "@/lib/api"
import { getSession, useSessions } from "@/lib/session"
import { useSettings } from "@/lib/settings"
import { useApp } from "@/lib/store"
import { cn } from "@/lib/utils"

export function PaneView({ tabId, paneId }: { tabId: string; paneId: string }) {
  const sessionId = useApp((s) => s.panes[paneId]?.sessionId ?? null)
  const focused = useApp((s) => s.tabs.find((t) => t.id === tabId)?.focused === paneId)
  const multi = useApp((s) => (s.tabs.find((t) => t.id === tabId)?.panes.length ?? 1) > 1)
  const assistBar = useSettings((s) => s.assistBar && s.assistEnabled)
  const statsBar = useSettings((s) => s.statsBar)
  const editor = useApp((s) => s.panes[paneId]?.editor)
  const player = useApp((s) => s.panes[paneId]?.player)
  if (player)
    return (
      <div data-pane={paneId} data-focused={multi && focused} className="focus-ring-pane relative flex h-full min-h-0 min-w-0 flex-col" onMouseDownCapture={() => !focused && useApp.getState().focusPane(tabId, paneId)}>
        <PlayerView tabId={tabId} paneId={paneId} path={player.path} />
      </div>
    )
  if (editor)
    return (
      <div data-pane={paneId} data-focused={multi && focused} className="focus-ring-pane relative flex h-full min-h-0 min-w-0 flex-col" onMouseDownCapture={() => !focused && useApp.getState().focusPane(tabId, paneId)}>
        <EditorView tabId={tabId} paneId={paneId} sessionId={editor.sessionId} path={editor.path} />
      </div>
    )

  return (
    <div
      data-pane={paneId}
      data-focused={multi && focused}
      className="focus-ring-pane relative flex h-full min-h-0 min-w-0 flex-col"
      onMouseDownCapture={() => {
        if (!focused) useApp.getState().focusPane(tabId, paneId)
      }}
    >
      <PaneHeader tabId={tabId} paneId={paneId} sessionId={sessionId} focused={focused} />
      {sessionId ? (
        <>
          <div className="relative min-h-0 flex-1 overflow-hidden" style={{ background: "var(--term-bg)" }}>
            <TerminalView sessionId={sessionId} focused={focused} />
            <SuggestOverlay sessionId={sessionId} />
            <PromptOverlay sessionId={sessionId} />
            <AiPanel sessionId={sessionId} />
            <HistorySearch sessionId={sessionId} />
            <WatchBar sessionId={sessionId} paneId={paneId} />
            <FindBar sessionId={sessionId} paneId={paneId} />
            <PortOfferChip sessionId={sessionId} />
          </div>
          <InstallKey sessionId={sessionId} />
          {statsBar && !getSession(sessionId)?.isLocal && <StatsBar sessionId={sessionId} />}
          {assistBar && <AssistBar sessionId={sessionId} />}
        </>
      ) : (
        <Launcher paneId={paneId} />
      )}
    </div>
  )
}

function TerminalView({ sessionId, focused }: { sessionId: string; focused: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = ref.current
    const session = getSession(sessionId)
    if (!el || !session) return
    session.attach(el)
    let frame = 0
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => session.fit())
    })
    ro.observe(el)
    return () => {
      ro.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [sessionId])
  useEffect(() => {
    if (focused) getSession(sessionId)?.focus()
  }, [focused, sessionId])

  // Files dropped from the desktop: upload them over SSH, or paste their paths into a local shell.
  const [dropping, setDropping] = useState<string | null>(null)
  useEffect(() => {
    let unlisten: (() => void) | undefined
    let alive = true
    const inside = (x: number, y: number) => {
      const r = ref.current?.getBoundingClientRect()
      const dpr = window.devicePixelRatio || 1
      return !!r && r.width > 0 && x / dpr >= r.left && x / dpr <= r.right && y / dpr >= r.top && y / dpr <= r.bottom
    }
    const label = () => {
      const s = getSession(sessionId)
      if (!s || s.meta?.status !== "connected") return null
      return s.isLocal ? "Drop to paste the file paths" : `Drop to upload to ${s.meta?.cwd ?? "the shell's folder"}`
    }
    getCurrentWebview()
      .onDragDropEvent((ev) => {
        const p = ev.payload
        if (p.type === "over") setDropping(inside(p.position.x, p.position.y) ? label() : null)
        else if (p.type === "drop") {
          setDropping(null)
          const s = getSession(sessionId)
          if (!s || !p.paths.length || !inside(p.position.x, p.position.y) || s.meta?.status !== "connected") return
          if (s.isLocal) {
            s.term.paste(p.paths.map((x) => (/[\s'"&()]/.test(x) ? `"${x}"` : x)).join(" "))
            s.focus()
          } else {
            import("@/lib/sftp").then((m) => m.uploadToShellFolder(sessionId, p.paths)).catch((e) => toast.error(errorMessage(e)))
          }
        } else setDropping(null)
      })
      .then((u) => {
        if (alive) unlisten = u
        else u()
      })
    return () => {
      alive = false
      unlisten?.()
    }
  }, [sessionId])

  return (
    <>
      <div ref={ref} className="absolute inset-0" />
      {dropping && (
        <div className="pointer-events-none absolute inset-2 z-[45] grid place-items-center rounded-md border-2 border-dashed border-signal bg-background/70">
          <span className="flex items-center gap-2 text-sm font-medium">
            <Upload className="size-4" /> {dropping}
          </span>
        </div>
      )}
    </>
  )
}

/** "A web server is running on port 5173": forward it and open it in the browser. */
function PortOfferChip({ sessionId }: { sessionId: string }) {
  const offer = useSessions((s) => s.meta[sessionId]?.portOffer ?? null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!offer) return
    const t = window.setTimeout(() => getSession(sessionId)?.dismissPortOffer(), 45_000)
    return () => window.clearTimeout(t)
  }, [offer, sessionId])
  if (!offer) return null
  const go = async () => {
    setBusy(true)
    try {
      const local = await getSession(sessionId)?.forwardAndOpen(offer)
      if (local)
        toast.success(`Forwarding localhost:${local} to port ${offer.port} on the server`, {
          description: "Stop it from the connection details (the ⇄ in the pane header).",
        })
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="absolute right-3 bottom-3 z-[45] flex items-center gap-2 rounded-md border bg-popover py-1.5 pr-1.5 pl-3 text-sm shadow-lg">
      <Globe className="size-4 text-signal-text" />
      <span>
        A web server is running on port <span className="font-mono">{offer.port}</span>
      </span>
      <button
        onClick={go}
        disabled={busy}
        className="rounded-sm bg-signal px-2 py-0.5 text-xs font-medium text-signal-foreground hover:opacity-90 disabled:opacity-60"
      >
        {busy ? "Forwarding…" : "Open in browser"}
      </button>
      <button aria-label="Dismiss" onClick={() => getSession(sessionId)?.dismissPortOffer()} className="grid size-6 place-items-center rounded-sm text-muted-foreground hover:bg-muted">
        <X className="size-3.5" />
      </button>
    </div>
  )
}

function PaneHeader({
  tabId,
  paneId,
  sessionId,
  focused,
}: {
  tabId: string
  paneId: string
  sessionId: string | null
  focused: boolean
}) {
  const meta = useSessions((s) => (sessionId ? s.meta[sessionId] : undefined))
  const t = meta?.target
  const status = meta?.status
  const broadcasting = useApp((s) => !!s.tabs.find((x) => x.id === tabId)?.broadcast && !!sessionId)
  const activeForwards = meta?.forwards.filter((f) => f.active).length ?? 0
  const detail =
    status === "connected"
      ? `${meta?.user || t?.username}@${t?.address}${t?.port !== 22 ? `:${t?.port}` : ""}`
      : meta?.message || (t ? `${t.address}:${t.port}` : "")
  const prod = !!t?.production
  const multi = useApp((s) => (s.tabs.find((x) => x.id === tabId)?.panes.length ?? 1) > 1)
  const zoomed = useApp((s) => s.tabs.find((x) => x.id === tabId)?.zoomed === paneId)
  return (
    <div
      onDoubleClick={(e) => {
        if (multi && !(e.target as HTMLElement).closest("button")) useApp.getState().toggleZoom(tabId, paneId)
      }}
      className={cn(
        "relative flex h-7 shrink-0 items-center gap-2 border-b bg-sidebar px-2 text-xs text-muted-foreground",
        focused && "text-foreground",
        prod && "border-t-2 border-t-destructive bg-destructive/10"
      )}
    >
      {prod && <span className="shrink-0 rounded-sm bg-destructive px-1.5 text-xs font-semibold tracking-wide text-white">PRODUCTION</span>}
      {meta ? <StatusDot status={meta.status} color={t?.color} /> : <span className="size-2 rounded-full border" />}
      <span className="truncate font-medium">{t?.name ?? "Empty pane"}</span>
      {detail && <span className="truncate font-mono text-xs text-muted-foreground">{detail}</span>}
      {meta?.via.length ? <span className="hidden truncate text-xs text-muted-foreground lg:inline">via {meta.via.join(" → ")}</span> : null}
      {meta?.remoteTitle && status === "connected" && (
        <span className="hidden truncate text-xs text-muted-foreground/70 lg:inline">— {meta.remoteTitle}</span>
      )}
      <div className="ml-auto flex items-center gap-0.5">
        {meta?.reconnectIn != null && (
          <button
            onClick={() => getSession(sessionId)?.connect()}
            className="mr-1 rounded-sm bg-signal-subtle px-1.5 text-xs text-signal-text"
            title="Reconnect now"
          >
            Reconnecting in {meta.reconnectIn}s
          </button>
        )}
        {meta?.castPath && (
          <button
            onClick={() => {
              const p = getSession(sessionId)?.stopRecording()
              if (p) toast("Recording saved", { action: { label: "Replay", onClick: () => useApp.getState().openPlayer(p) } })
            }}
            className="mr-1 flex items-center gap-1 rounded-sm px-1 text-xs text-destructive hover:bg-muted"
            title={`Recording to ${meta.castPath}. Click to stop.`}
          >
            <Video className="size-3 animate-pulse" /> REC
          </button>
        )}
        {meta?.logPath && (
          <button
            onClick={() => getSession(sessionId)?.stopLog()}
            className="mr-1 flex items-center gap-1 rounded-sm px-1 text-xs text-destructive hover:bg-muted"
            title={`Recording to ${meta.logPath}. Click to stop.`}
          >
            <Circle className="size-2.5 animate-pulse fill-current" /> REC
          </button>
        )}
        {meta?.alertAt && <span key={meta.alertAt} className="alert-flash pointer-events-none absolute inset-0" />}
        {meta?.watch && sessionId && (
          <button
            onClick={() => editWatch(paneId)}
            className="mr-1 flex items-center gap-1 rounded-sm px-1 text-xs text-signal-text hover:bg-muted"
            title={`Alerting when output contains: ${meta.watch.pattern}`}
          >
            <Bell className="size-3" /> {meta.watch.pattern.length > 14 ? meta.watch.pattern.slice(0, 13) + "…" : meta.watch.pattern}
          </button>
        )}
        {t?.tmux && status === "connected" && getSession(sessionId)?.keepsRunning && (
          <span className="mr-1 flex items-center gap-1 rounded-sm px-1 text-xs text-muted-foreground" title={`Runs in tmux session ${t.tmux} on the server: it keeps going if the connection drops or you close this pane.`}>
            <Layers className="size-3" /> tmux
          </span>
        )}
        {broadcasting && (
          <span className="mr-1 flex items-center gap-1 rounded-sm bg-signal-subtle px-1.5 text-xs font-medium text-signal-text" title="Typing here goes to every terminal in this tab">
            <Radio className="size-3" /> Broadcast
          </span>
        )}
        {sessionId && status === "connected" && !meta?.target.kind?.startsWith("local") && (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                onClick={() => openSessionInfo(sessionId)}
                className="mr-1 flex h-5 items-center gap-1 rounded-sm px-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
                aria-label="Connection details"
              >
                {meta?.info?.postQuantum ? <ShieldCheck className="size-3.5 text-success" /> : <Info className="size-3.5" />}
                {meta?.info?.postQuantum && <span className="font-mono">PQ</span>}
                {activeForwards > 0 && (
                  <span className="flex items-center gap-0.5 font-mono">
                    <ArrowRightLeft className="size-3" />
                    {activeForwards}
                  </span>
                )}
              </button>
            </TooltipTrigger>
            <TooltipContent>
              {meta?.info ? ` key exchange (${meta.info.kex})` : "Connection details"}
              {activeForwards > 0 && ` · ${activeForwards} port forward${activeForwards > 1 ? "s" : ""}`}
            </TooltipContent>
          </Tooltip>
        )}
        {sessionId && (status === "closed" || status === "error") && (
          <HeaderButton label="Reconnect" onClick={() => getSession(sessionId)?.connect()}>
            <RotateCw />
          </HeaderButton>
        )}
        {multi && (
          <HeaderButton label={zoomed ? "Restore the split (Ctrl+Shift+M)" : "Zoom this pane (Ctrl+Shift+M)"} onClick={() => useApp.getState().toggleZoom(tabId, paneId)}>
            {zoomed ? <Minimize2 /> : <Maximize2 />}
          </HeaderButton>
        )}
        <HeaderButton label="Split right (Ctrl+Shift+D)" onClick={() => splitWith(tabId, paneId, "right", true)}>
          <Columns2 />
        </HeaderButton>
        <HeaderButton label="Split down (Ctrl+Shift+E)" onClick={() => splitWith(tabId, paneId, "down", true)}>
          <Rows2 />
        </HeaderButton>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button aria-label="More" className="grid size-5 place-items-center rounded-sm hover:bg-muted hover:text-foreground">
              <MoreHorizontal className="size-3.5" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            <DropdownMenuItem onClick={() => splitWith(tabId, paneId, "right", false)}>
              <Columns2 /> Split right (empty)
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => splitWith(tabId, paneId, "down", false)}>
              <Rows2 /> Split down (empty)
            </DropdownMenuItem>
            {sessionId && (
              <>
                <DropdownMenuItem onClick={() => duplicateSession(sessionId, "tab")}>
                  <Copy /> Duplicate in new tab
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => useApp.getState().movePane(tabId, paneId, null)}>
                  <ArrowUpRight /> Move to new tab
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => {
                    const s = getSession(sessionId)
                    if (!s) return
                    s.term.selectAll()
                    copyText(s.term.getSelection())
                    s.term.clearSelection()
                  }}
                >
                  <Copy /> Copy all output
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => {
                    const o = getSession(sessionId)?.lastCommandOutput()
                    if (!o?.output) return void toast("The last command didn't print anything.")
                    copyText(o.output)
                    toast.success(`Copied the output of ${o.command.length > 40 ? o.command.slice(0, 39) + "…" : o.command}`)
                  }}
                >
                  <Copy /> Copy the last command's output
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => getSession(sessionId)?.term.clear()}>Clear scrollback</DropdownMenuItem>
                {status === "connected" && !getSession(sessionId)?.isLocal && (
                  <DropdownMenuItem onClick={() => openInstallKey(sessionId)}>
                    <KeyRound /> Install a key on this server…
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onClick={() => openHistorySearch(sessionId)}>
                  <History /> Search command history <span className="ml-auto text-xs text-muted-foreground">Ctrl+Shift+R</span>
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => editWatch(paneId)}>
                  <Bell /> {meta?.watch ? "Change the output alert…" : "Alert me when output contains…"}
                </DropdownMenuItem>
                {meta?.logPath ? (
                  <DropdownMenuItem onClick={() => getSession(sessionId)?.stopLog()}>
                    <CircleStop /> Stop recording
                  </DropdownMenuItem>
                ) : (
                  <DropdownMenuItem
                    onClick={async () => {
                      const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")
                      const path = await saveDialog({ title: "Record session output to", defaultPath: `${(t?.name ?? "session").replace(/[^\w.-]+/g, "_")}-${stamp}.log`, filters: [{ name: "Log", extensions: ["log", "txt"] }] })
                      if (path) getSession(sessionId)?.startLog(path)
                    }}
                  >
                    <Circle /> Record to file…
                  </DropdownMenuItem>
                )}
                {meta?.castPath ? (
                  <DropdownMenuItem
                    onClick={() => {
                      const p = getSession(sessionId)?.stopRecording()
                      if (p) toast("Recording saved", { action: { label: "Replay", onClick: () => useApp.getState().openPlayer(p) } })
                    }}
                  >
                    <CircleStop /> Stop the screen recording
                  </DropdownMenuItem>
                ) : (
                  <DropdownMenuItem
                    onClick={async () => {
                      const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")
                      const path = await saveDialog({
                        title: "Record the screen (asciinema)",
                        defaultPath: `${(t?.name ?? "session").replace(/[^\w.-]+/g, "_")}-${stamp}.cast`,
                        filters: [{ name: "asciinema recording", extensions: ["cast"] }],
                      })
                      if (path) getSession(sessionId)?.startRecording(path)
                    }}
                  >
                    <Video /> Record the screen (replayable)…
                  </DropdownMenuItem>
                )}
              </>
            )}
            <DropdownMenuSeparator />
            {sessionId && status === "connected" && getSession(sessionId)?.keepsRunning && (
              <DropdownMenuItem
                variant="destructive"
                onClick={async () => {
                  try {
                    await getSession(sessionId)?.endServerSession()
                  } catch (e) {
                    return void toast.error(errorMessage(e))
                  }
                  closePane(tabId, paneId)
                }}
              >
                <PowerOff /> End the tmux session and close
              </DropdownMenuItem>
            )}
            <DropdownMenuItem variant="destructive" onClick={() => closePane(tabId, paneId)}>
              <X /> {sessionId && getSession(sessionId)?.keepsRunning ? "Close pane (keeps running)" : "Close pane"}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <HeaderButton label="Close (Ctrl+Shift+W)" onClick={() => closePane(tabId, paneId)}>
          <X />
        </HeaderButton>
      </div>
    </div>
  )
}

function HeaderButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          aria-label={label}
          onClick={onClick}
          className="grid size-5 place-items-center rounded-sm hover:bg-muted hover:text-foreground [&_svg]:size-3.5"
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

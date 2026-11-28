import { getCurrentWindow } from "@tauri-apps/api/window"
import { Copy, Minus, Square, X } from "lucide-react"
import { useEffect, useState } from "react"
import { LogoMark } from "@/components/notley/logo"
import { isTauri } from "@/lib/api"
import { useSessions } from "@/lib/session"
import { useApp } from "@/lib/store"
import { cn } from "@/lib/utils"

const isMac = typeof navigator !== "undefined" && /Macintosh|Mac OS X/.test(navigator.userAgent)

/** What the window is showing, for the title. */
function useSubtitle() {
  const view = useApp((s) => s.view)
  const unlocked = useApp((s) => s.vault?.unlocked)
  const sessionId = useApp((s) => {
    const t = s.tabs.find((x) => x.id === s.activeTab)
    return t ? s.panes[t.focused]?.sessionId : null
  })
  const editor = useApp((s) => {
    const t = s.tabs.find((x) => x.id === s.activeTab)
    return t ? s.panes[t.focused]?.editor?.path : undefined
  })
  const name = useSessions((s) => (sessionId ? s.meta[sessionId]?.target.name : undefined))
  if (!unlocked) return "Locked"
  if (view !== "workspace") return { fleet: "Run on hosts", keys: "SSH keys", vault: "Vault", appearance: "Appearance", settings: "Settings" }[view]
  return editor?.split("/").pop() ?? name ?? ""
}

/**
 * The window's title bar, drawn by the app so themes can color it. On macOS the
 * native traffic lights stay (the window uses an overlay title bar), so this
 * only leaves room for them.
 */
export function TitleBar() {
  const [maximized, setMaximized] = useState(false)
  const subtitle = useSubtitle()

  useEffect(() => {
    if (!isTauri || isMac) return
    const win = getCurrentWindow()
    let unlisten: (() => void) | undefined
    const sync = () => win.isMaximized().then(setMaximized).catch(() => {})
    sync()
    win.onResized(sync).then((u) => (unlisten = u))
    return () => unlisten?.()
  }, [])

  useEffect(() => {
    if (isTauri) getCurrentWindow().setTitle(subtitle ? `${subtitle} · Notley SSH` : "Notley SSH").catch(() => {})
  }, [subtitle])

  const win = isTauri ? getCurrentWindow() : null
  return (
    <div
      data-tauri-drag-region
      className="flex h-9 shrink-0 items-center border-b text-xs select-none"
      style={{ background: "var(--titlebar)", color: "var(--muted-foreground)" }}
    >
      <div data-tauri-drag-region className={cn("flex min-w-0 flex-1 items-center gap-2", isMac ? "pl-20" : "pl-3")}>
        <LogoMark className="pointer-events-none size-4" />
        <span data-tauri-drag-region className="font-medium text-foreground">
          Notley SSH
        </span>
        {subtitle && (
          <span data-tauri-drag-region className="truncate">
            · {subtitle}
          </span>
        )}
      </div>
      {!isMac && win && (
        <div className="flex h-full">
          <WindowButton label="Minimize" onClick={() => win.minimize()}>
            <Minus />
          </WindowButton>
          <WindowButton label={maximized ? "Restore" : "Maximize"} onClick={() => win.toggleMaximize()}>
            {maximized ? <Copy className="-scale-x-100" /> : <Square />}
          </WindowButton>
          <WindowButton label="Close" onClick={() => win.close()} danger>
            <X />
          </WindowButton>
        </div>
      )}
    </div>
  )
}

function WindowButton({ label, onClick, danger, children }: { label: string; onClick: () => void; danger?: boolean; children: React.ReactNode }) {
  return (
    <button
      aria-label={label}
      title={label}
      onClick={onClick}
      className={cn(
        "grid h-full w-12 place-items-center text-muted-foreground transition-colors hover:text-foreground [&_svg]:size-3.5 [&_svg]:stroke-[1.5]",
        danger ? "hover:bg-[#c42b1c] hover:text-white" : "hover:bg-foreground/10"
      )}
    >
      {children}
    </button>
  )
}

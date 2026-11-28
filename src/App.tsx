import { useEffect, useState } from "react"
import { useTheme } from "@/components/theme-provider"
import { LockScreen } from "@/components/lock-screen"
import { Shell } from "@/components/shell"
import { TitleBar } from "@/components/title-bar"
import { Spinner } from "@/components/ui/spinner"
import { api, isTauri } from "@/lib/api"
import { useSettings } from "@/lib/settings"
import { useApp } from "@/lib/store"

export default function App() {
  const vault = useApp((s) => s.vault)
  const loaded = useSettings((s) => s.loaded)
  const themeId = useSettings((s) => s.themeId)
  const customThemes = useSettings((s) => s.customThemes)
  const autoLock = useSettings((s) => s.autoLockMinutes)
  const lockWithWindows = useSettings((s) => s.lockWithWindows)
  const hideFromCapture = useSettings((s) => s.hideFromCapture)
  const autoUpdate = useSettings((s) => s.autoUpdate)
  const { setTheme } = useTheme()
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    useSettings.getState().load()
    if (isTauri) useApp.getState().refreshVault().catch(() => setFailed(true))
  }, [])

  useEffect(() => {
    setTheme(useSettings.getState().theme().dark ? "dark" : "light")
  }, [themeId, customThemes, setTheme])

  // The backend locks the vault when Windows locks; show the lock screen when it does.
  useEffect(() => {
    if (!isTauri) return
    let unlisten: (() => void) | undefined
    let alive = true
    import("@tauri-apps/api/event").then(({ listen }) =>
      listen("vault-locked", () => useApp.getState().locked()).then((u) => {
        if (alive) unlisten = u
        else u()
      })
    )
    return () => {
      alive = false
      unlisten?.()
    }
  }, [])

  useEffect(() => {
    if (!isTauri || !loaded) return
    api.setLockWithOs(lockWithWindows).catch(() => {})
  }, [loaded, lockWithWindows])

  // Background update checks.
  useEffect(() => {
    if (!isTauri || !loaded || !autoUpdate) return
    let stop: (() => void) | undefined
    let alive = true
    import("@/lib/updates").then((m) => {
      if (alive) stop = m.startUpdateChecks()
    })
    return () => {
      alive = false
      stop?.()
    }
  }, [loaded, autoUpdate])

  // Keep the window out of screenshots and screen sharing, if asked.
  useEffect(() => {
    if (!isTauri || !loaded) return
    import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow().setContentProtected(hideFromCapture)).catch(() => {})
  }, [loaded, hideFromCapture])

  // Lock the vault after a period of no keyboard or mouse activity.
  useEffect(() => {
    if (!vault?.unlocked || !autoLock) return
    let timer = window.setTimeout(lock, autoLock * 60_000)
    function lock() {
      api.vaultLock().finally(() => useApp.getState().locked())
    }
    const bump = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(lock, autoLock * 60_000)
    }
    const events = ["keydown", "mousedown", "mousemove", "wheel"] as const
    for (const e of events) window.addEventListener(e, bump, { passive: true, capture: true })
    return () => {
      window.clearTimeout(timer)
      for (const e of events) window.removeEventListener(e, bump, { capture: true })
    }
  }, [vault?.unlocked, autoLock])

  if (!isTauri) {
    return (
      <div className="grid h-full place-items-center p-8 text-center text-sm text-muted-foreground">
        <div className="max-w-sm space-y-2">
          <p className="text-base font-medium text-foreground">Notley SSH runs as a desktop app</p>
          <p>
            Start it with <code className="font-mono">npm run app</code>. This browser page can't reach the SSH engine.
          </p>
        </div>
      </div>
    )
  }
  let body: React.ReactNode
  if (failed) body = <div className="grid h-full place-items-center text-sm text-destructive">Couldn't start the vault.</div>
  else if (!loaded || !vault)
    body = (
      <div className="grid h-full place-items-center">
        <Spinner />
      </div>
    )
  else if (!vault.unlocked) body = <LockScreen exists={vault.exists} />
  else body = <Shell />
  return (
    <div className="flex h-full flex-col">
      <TitleBar />
      <div className="min-h-0 flex-1">{body}</div>
    </div>
  )
}

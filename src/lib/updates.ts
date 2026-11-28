import { invoke } from "@tauri-apps/api/core"
import { create } from "zustand"
import { toast } from "sonner"
import { errorMessage } from "./api"
import { allSessions } from "./session"

/**
 * Updates from the release feed set in tauri.conf.json (plugins.updater.endpoints).
 * Update bundles are signed in CI; the app only installs ones signed with the key
 * whose public half is built into it.
 */

type Available = { version: string; notes: string; date?: string }
type UpdateState = {
  configured: boolean | null
  checking: boolean
  available: Available | null
  /** 0..1 while downloading. */
  progress: number | null
  lastChecked: number | null
  error: string | null
}

export const useUpdates = create<UpdateState>(() => ({
  configured: null,
  checking: false,
  available: null,
  progress: null,
  lastChecked: null,
  error: null,
}))

let pending: import("@tauri-apps/plugin-updater").Update | null = null

export async function feedConfigured(): Promise<boolean> {
  const cached = useUpdates.getState().configured
  if (cached !== null) return cached
  const yes = await invoke<boolean>("update_feed_configured").catch(() => false)
  useUpdates.setState({ configured: yes })
  return yes
}

/** Look for an update. `quiet` checks (on a timer) don't report "you're up to date" or errors. */
export async function checkForUpdate(quiet: boolean) {
  if (!(await feedConfigured())) {
    if (!quiet) useUpdates.setState({ error: "This build has no update feed configured." })
    return
  }
  if (useUpdates.getState().checking || useUpdates.getState().progress !== null) return
  useUpdates.setState({ checking: true, error: null })
  try {
    const { check } = await import("@tauri-apps/plugin-updater")
    const update = await check()
    useUpdates.setState({ lastChecked: Date.now() })
    if (!update) {
      pending = null
      useUpdates.setState({ available: null })
      if (!quiet) toast.success("Notley SSH is up to date")
      return
    }
    const fresh = pending?.version !== update.version
    pending = update
    useUpdates.setState({ available: { version: update.version, notes: update.body ?? "", date: update.date } })
    if (fresh) announce(update.version)
  } catch (e) {
    const msg = errorMessage(e)
    // No published release yet means there's no latest.json to fetch.
    const friendly = /valid release JSON|404/i.test(msg) ? "No release has been published yet." : msg
    if (!quiet) useUpdates.setState({ error: friendly })
  } finally {
    useUpdates.setState({ checking: false })
  }
}

/** Open connections, which an update restart will close. */
export function openConnections() {
  return allSessions().filter((s) => s.meta?.status === "connected").length
}

function announce(version: string) {
  const open = openConnections()
  toast(`Notley SSH ${version} is available`, {
    id: "update",
    duration: Infinity,
    description:
      open > 0
        ? `Installing takes a few seconds and reopens the app, which closes your ${open} open connection${open > 1 ? "s" : ""}.`
        : "Installing takes a few seconds and reopens the app.",
    action: { label: "Install and restart", onClick: () => void installUpdate() },
  })
}

/** Download, install and restart. Open connections close when the app restarts. */
export async function installUpdate() {
  if (!pending) return
  useUpdates.setState({ progress: 0, error: null })
  const id = toast.loading(`Downloading Notley SSH ${pending.version}`, { id: "update" })
  try {
    let total = 0
    let got = 0
    await pending.downloadAndInstall((ev) => {
      if (ev.event === "Started") total = ev.data.contentLength ?? 0
      else if (ev.event === "Progress") {
        got += ev.data.chunkLength
        if (total) {
          useUpdates.setState({ progress: got / total })
          toast.loading(`Downloading Notley SSH ${pending?.version} · ${Math.floor((got / total) * 100)}%`, { id })
        }
      } else if (ev.event === "Finished") toast.loading("Installing…", { id })
    })
    const { relaunch } = await import("@tauri-apps/plugin-process")
    await relaunch()
  } catch (e) {
    useUpdates.setState({ progress: null, error: errorMessage(e) })
    toast.error(`The update didn't install: ${errorMessage(e)}`, { id })
  }
}

/** Check shortly after start, then every six hours. */
export function startUpdateChecks(): () => void {
  const first = window.setTimeout(() => void checkForUpdate(true), 15_000)
  const every = window.setInterval(() => void checkForUpdate(true), 6 * 60 * 60_000)
  return () => {
    window.clearTimeout(first)
    window.clearInterval(every)
  }
}

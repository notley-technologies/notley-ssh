import { isTauri } from "./api"

let permission: boolean | null = null

/** A desktop notification, asking for permission the first time. */
export async function notify(title: string, body: string) {
  if (!isTauri) return
  try {
    const n = await import("@tauri-apps/plugin-notification")
    if (permission === null) permission = await n.isPermissionGranted()
    if (!permission) permission = (await n.requestPermission()) === "granted"
    if (permission) n.sendNotification({ title, body })
  } catch {
    /* notifications unavailable */
  }
}

export function formatDuration(ms: number) {
  const s = Math.round(ms / 1000)
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ${s % 60}s`
  return `${Math.floor(m / 60)}h ${m % 60}m`
}

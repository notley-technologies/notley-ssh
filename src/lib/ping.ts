import { useEffect } from "react"
import { create } from "zustand"
import { api, type Host } from "./api"

type Ping = { ms: number | null; at: number }

/** Reachability of saved hosts: TCP connect time to their SSH port. */
export const usePings = create<{ pings: Record<string, Ping> }>(() => ({ pings: {} }))

const INTERVAL = 60_000
const CONCURRENCY = 6
let running = false

async function pingAll(hosts: Host[]) {
  if (running) return
  running = true
  try {
    // Hosts behind a jump host usually aren't reachable directly; skip them.
    const queue = hosts.filter((h) => !h.jumpHostId)
    const work = async () => {
      for (let h = queue.shift(); h; h = queue.shift()) {
        const ms = await api.hostPing(h.address, h.port).catch(() => null)
        usePings.setState((s) => ({ pings: { ...s.pings, [h.id]: { ms, at: Date.now() } } }))
      }
    }
    await Promise.all(Array.from({ length: CONCURRENCY }, work))
  } finally {
    running = false
  }
}

/** Ping hosts now and every minute while the caller is mounted and the window is visible. */
export function usePingLoop(hosts: Host[], enabled: boolean) {
  useEffect(() => {
    if (!enabled || !hosts.length) return
    const tick = () => {
      if (document.visibilityState === "visible") pingAll(hosts)
    }
    tick()
    const t = window.setInterval(tick, INTERVAL)
    return () => window.clearInterval(t)
  }, [hosts, enabled])
}

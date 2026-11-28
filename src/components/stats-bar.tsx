import { Clock, Cpu, HardDrive, MemoryStick } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { api } from "@/lib/api"
import { getSession, useSessions } from "@/lib/session"
import { cn } from "@/lib/utils"

type Stats = { load: number; cores: number; memUsed: number; memTotal: number; diskPct: number; diskUsed: number; diskTotal: number; uptime: number }

const CMD = `sh -c 'cat /proc/loadavg; nproc 2>/dev/null || grep -c ^processor /proc/cpuinfo; grep -E "^(MemTotal|MemAvailable):" /proc/meminfo; df -kP / | tail -n 1; cat /proc/uptime' 2>/dev/null`

function parse(out: string): Stats | null {
  const lines = out.trim().split("\n")
  if (lines.length < 6) return null
  const load = parseFloat(lines[0].split(/\s+/)[0])
  const cores = parseInt(lines[1], 10) || 1
  const kb = (l: string) => parseInt(l.replace(/\D+/g, " ").trim().split(" ")[0], 10) * 1024
  const memTotal = kb(lines[2])
  const memAvail = kb(lines[3])
  const df = lines[4].trim().split(/\s+/)
  const diskTotal = parseInt(df[1], 10) * 1024
  const diskUsed = parseInt(df[2], 10) * 1024
  const diskPct = parseInt(df[4], 10)
  const uptime = parseFloat(lines[5].split(/\s+/)[0])
  if ([load, memTotal, memAvail, diskPct, uptime].some((n) => Number.isNaN(n))) return null
  return { load, cores, memUsed: memTotal - memAvail, memTotal, diskPct, diskUsed, diskTotal, uptime }
}

const gb = (n: number) => (n >= 1e12 ? `${(n / 1e12).toFixed(1)} TB` : n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.round(n / 1e6)} MB`)

function upFor(s: number) {
  const d = Math.floor(s / 86400)
  const h = Math.floor((s % 86400) / 3600)
  const m = Math.floor((s % 3600) / 60)
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`
}

function Meter({ pct }: { pct: number }) {
  const p = Math.max(0, Math.min(100, pct))
  return (
    <span className="relative h-1.5 w-10 overflow-hidden rounded-full bg-muted">
      <span
        className={cn("absolute inset-y-0 left-0 rounded-full", p > 90 ? "bg-destructive" : p > 70 ? "bg-signal" : "bg-success")}
        style={{ width: `${p}%` }}
      />
    </span>
  )
}

/** Load, memory, disk and uptime for Linux servers, refreshed every few seconds. */
export function StatsBar({ sessionId }: { sessionId: string }) {
  const status = useSessions((s) => s.meta[sessionId]?.status)
  const [stats, setStats] = useState<Stats | null>(null)
  const [unsupported, setUnsupported] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (status !== "connected" || unsupported) return
    let alive = true
    let failures = 0
    let timer = 0
    const tick = async () => {
      const id = getSession(sessionId)?.backendId
      // Skip work while the pane is hidden (another tab) or the window is minimized.
      const visible = !!ref.current?.offsetParent && document.visibilityState === "visible"
      if (id && visible) {
        try {
          const r = await api.sshExec(id, CMD)
          const s = parse(r.stdout)
          if (!alive) return
          if (s) {
            setStats(s)
            failures = 0
          } else if (++failures >= 2) {
            setUnsupported(true)
            return
          }
        } catch {
          /* transient; try again next tick */
        }
      }
      if (alive) timer = window.setTimeout(tick, 5000)
    }
    timer = window.setTimeout(tick, 1500)
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [sessionId, status, unsupported])

  if (status !== "connected" || unsupported) return <div ref={ref} />
  return (
    <div ref={ref} className="flex h-6 shrink-0 items-center gap-4 overflow-hidden border-t bg-sidebar px-2.5 font-mono text-xs whitespace-nowrap text-muted-foreground">
      {stats ? (
        <>
          <span className="flex items-center gap-1.5" title={`Load average over 1 minute, ${stats.cores} cores`}>
            <Cpu className="size-3" /> {stats.load.toFixed(2)} <Meter pct={(stats.load / stats.cores) * 100} />
          </span>
          <span className="flex items-center gap-1.5" title="Memory in use">
            <MemoryStick className="size-3" /> {gb(stats.memUsed)} / {gb(stats.memTotal)} <Meter pct={(stats.memUsed / stats.memTotal) * 100} />
          </span>
          <span className="flex items-center gap-1.5" title={`/ uses ${gb(stats.diskUsed)} of ${gb(stats.diskTotal)}`}>
            <HardDrive className="size-3" /> / {stats.diskPct}% <Meter pct={stats.diskPct} />
          </span>
          <span className="flex items-center gap-1.5" title="Uptime">
            <Clock className="size-3" /> up {upFor(stats.uptime)}
          </span>
        </>
      ) : (
        <span>Reading server stats…</span>
      )}
    </div>
  )
}

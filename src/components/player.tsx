import { Terminal } from "@xterm/xterm"
import { Film, Pause, Play, RotateCcw, X } from "lucide-react"
import { useCallback, useEffect, useRef, useState } from "react"
import { Slider } from "@/components/ui/slider"
import { Spinner } from "@/components/ui/spinner"
import { closePane } from "@/lib/actions"
import { api, errorMessage } from "@/lib/api"
import { parseCast, type Cast } from "@/lib/cast"
import { fontFamily } from "@/lib/fonts"
import { useSettings } from "@/lib/settings"
import { toXtermTheme } from "@/lib/themes"
import { cn } from "@/lib/utils"

const SPEEDS = [0.5, 1, 2, 4, 8]

function fmt(s: number) {
  const m = Math.floor(s / 60)
  return `${m}:${String(Math.floor(s % 60)).padStart(2, "0")}`
}

/** Plays an asciinema v2 recording in a read-only terminal. */
export function PlayerView({ tabId, paneId, path }: { tabId: string; paneId: string; path: string }) {
  const host = useRef<HTMLDivElement>(null)
  const term = useRef<Terminal | null>(null)
  const cast = useRef<Cast | null>(null)
  const clock = useRef(0)
  const next = useRef(0)
  const [error, setError] = useState<string | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState(1)
  const [time, setTime] = useState(0)
  const s = useSettings()
  const name = path.split(/[\\/]/).pop()

  // Load and set up a terminal at the recording's size.
  useEffect(() => {
    let disposed = false
    api
      .readTextFile(path)
      .then((text) => {
        if (disposed) return
        const c = parseCast(text)
        cast.current = c
        const t = new Terminal({
          cols: c.width,
          rows: c.height,
          disableStdin: true,
          cursorBlink: false,
          scrollback: 5000,
          fontFamily: fontFamily(s.fontId, s.customFont),
          fontSize: s.fontSize,
          lineHeight: s.lineHeight,
          theme: toXtermTheme(s.theme().term),
          minimumContrastRatio: s.readableColors ? 4.5 : 1,
          allowProposedApi: true,
        })
        term.current = t
        if (host.current) t.open(host.current)
        setLoaded(true)
        setPlaying(true)
      })
      .catch((e) => setError(e instanceof Error ? e.message : errorMessage(e)))
    return () => {
      disposed = true
      term.current?.dispose()
      term.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path])

  /** Jump to `target` seconds by replaying everything up to it in one write. */
  const seek = useCallback((target: number) => {
    const t = term.current
    const c = cast.current
    if (!t || !c) return
    t.reset()
    let buf = ""
    let i = 0
    for (; i < c.events.length && c.events[i].t <= target; i++) {
      const ev = c.events[i]
      if (ev.kind === "o") buf += ev.data
      else {
        t.write(buf)
        buf = ""
        const [w, h] = ev.data.split("x").map(Number)
        if (w && h) t.resize(w, h)
      }
    }
    t.write(buf)
    clock.current = target
    next.current = i
    setTime(target)
  }, [])

  // Playback loop.
  useEffect(() => {
    if (!playing || !loaded) return
    let raf = 0
    let last = performance.now()
    const step = (now: number) => {
      const c = cast.current
      const t = term.current
      if (!c || !t) return
      clock.current += ((now - last) / 1000) * speed
      last = now
      let buf = ""
      while (next.current < c.events.length && c.events[next.current].t <= clock.current) {
        const ev = c.events[next.current++]
        if (ev.kind === "o") buf += ev.data
        else {
          t.write(buf)
          buf = ""
          const [w, h] = ev.data.split("x").map(Number)
          if (w && h) t.resize(w, h)
        }
      }
      if (buf) t.write(buf)
      setTime(Math.min(clock.current, c.duration))
      if (next.current >= c.events.length) {
        setPlaying(false)
        return
      }
      raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [playing, loaded, speed])

  const duration = cast.current?.duration ?? 0
  const ended = loaded && time >= duration && !playing
  const toggle = () => {
    if (ended) seek(0)
    setPlaying(!playing || ended)
  }

  return (
    <div className="flex h-full min-h-0 flex-col" style={{ background: s.theme().term.background }}>
      <div className="flex h-7 shrink-0 items-center gap-2 border-b bg-sidebar px-2 text-xs">
        <Film className="size-3.5 text-muted-foreground" />
        <span className="font-medium">{name}</span>
        {cast.current?.title && <span className="truncate text-muted-foreground">· {cast.current.title}</span>}
        {cast.current && (
          <span className="ml-auto font-mono text-muted-foreground">
            {cast.current.width}×{cast.current.height}
          </span>
        )}
        <button
          aria-label="Close"
          onClick={() => closePane(tabId, paneId)}
          className={cn("grid size-5 place-items-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground", !cast.current && "ml-auto")}
        >
          <X className="size-3.5" />
        </button>
      </div>
      <div className="relative min-h-0 flex-1 overflow-auto p-3" onClick={toggle}>
        <div ref={host} className="inline-block" />
        {!loaded && !error && (
          <div className="absolute inset-0 grid place-items-center">
            <Spinner />
          </div>
        )}
        {error && <div className="absolute inset-x-4 top-4 rounded-md border border-destructive/40 bg-popover p-3 text-sm text-destructive">{error}</div>}
      </div>
      <div className="flex h-10 shrink-0 items-center gap-3 border-t bg-sidebar px-3">
        <button aria-label={playing ? "Pause" : "Play"} onClick={toggle} disabled={!loaded} className="grid size-7 place-items-center rounded-sm hover:bg-muted">
          {playing ? <Pause className="size-4" /> : ended ? <RotateCcw className="size-4" /> : <Play className="size-4" />}
        </button>
        <span className="w-24 shrink-0 font-mono text-xs text-muted-foreground">
          {fmt(time)} / {fmt(duration)}
        </span>
        <Slider className="flex-1" value={[time]} min={0} max={Math.max(duration, 0.01)} step={0.1} onValueChange={([v]) => seek(v)} disabled={!loaded} />
        <div className="flex gap-0.5 rounded-md bg-muted p-0.5">
          {SPEEDS.map((x) => (
            <button key={x} onClick={() => setSpeed(x)} className={cn("rounded-sm px-1.5 py-0.5 font-mono text-xs text-muted-foreground", speed === x && "bg-background text-foreground")}>
              {x}×
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

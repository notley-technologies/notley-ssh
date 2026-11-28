import { api } from "./api"

/**
 * Records terminal output as an asciinema v2 cast: a JSON header line, then one
 * `[seconds, "o", text]` line per output chunk (and `"r"` for resizes). Only
 * output is recorded, never keystrokes, so passwords typed at prompts aren't
 * captured unless the server echoes them.
 */
export class CastRecorder {
  private readonly path: string
  private readonly start = performance.now()
  private decoder = new TextDecoder()
  private lines: string[] = []
  private timer: number | undefined

  constructor(path: string, cols: number, rows: number, title: string) {
    this.path = path
    const header = { version: 2, width: cols, height: rows, timestamp: Math.floor(Date.now() / 1000), title, env: { TERM: "xterm-256color" } }
    this.lines.push(JSON.stringify(header))
    this.flush()
  }

  private t() {
    return Math.round(performance.now() - this.start) / 1000
  }

  output(bytes: Uint8Array) {
    const text = this.decoder.decode(bytes, { stream: true })
    if (text) this.push([this.t(), "o", text])
  }

  resize(cols: number, rows: number) {
    this.push([this.t(), "r", `${cols}x${rows}`])
  }

  private push(ev: [number, string, string]) {
    this.lines.push(JSON.stringify(ev))
    if (!this.timer) this.timer = window.setTimeout(() => this.flush(), 500)
  }

  private flush() {
    this.timer = undefined
    if (!this.lines.length) return
    const chunk = this.lines.join("\n") + "\n"
    this.lines = []
    api.logAppend(this.path, chunk).catch(() => {})
  }

  close() {
    window.clearTimeout(this.timer)
    const tail = this.decoder.decode()
    if (tail) this.lines.push(JSON.stringify([this.t(), "o", tail]))
    this.flush()
  }
}

export type CastEvent = { t: number; kind: "o" | "r"; data: string }
export type Cast = { width: number; height: number; title?: string; duration: number; events: CastEvent[] }

/** Parse a v2 cast. Pauses longer than `idleLimit` seconds are shortened to it. */
export function parseCast(text: string, idleLimit = 2): Cast {
  const lines = text.split("\n").filter((l) => l.trim())
  if (!lines.length) throw new Error("The file is empty.")
  let header: { version?: number; width?: number; height?: number; title?: string }
  try {
    header = JSON.parse(lines[0])
  } catch {
    throw new Error("That isn't an asciinema recording.")
  }
  if (header.version !== 2) throw new Error("Only asciinema v2 recordings are supported.")
  const events: CastEvent[] = []
  let prevRaw = 0
  let t = 0
  for (const line of lines.slice(1)) {
    let ev: [number, string, string]
    try {
      ev = JSON.parse(line)
    } catch {
      continue // a recording cut off mid-write still plays
    }
    if (!Array.isArray(ev) || (ev[1] !== "o" && ev[1] !== "r")) continue
    t += Math.min(Math.max(0, ev[0] - prevRaw), idleLimit)
    prevRaw = ev[0]
    events.push({ t, kind: ev[1], data: ev[2] })
  }
  return { width: header.width ?? 80, height: header.height ?? 24, title: header.title, duration: events.length ? events[events.length - 1].t : 0, events }
}

import { api } from "./api"

// CSI, OSC, and two-character escape sequences.
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g
const COMPLETE = /^\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/

/** Turn terminal output into readable text: no colors, no carriage-return redraws. */
export function toPlainText(s: string): string {
  return s
    .replace(ANSI, (m) => (m === "\r" ? m : ""))
    .replace(/\r+\n/g, "\n")
    .split("\n")
    .map((line) => (line.includes("\r") ? line.slice(line.lastIndexOf("\r") + 1) : line))
    .join("\n")
}

/** Appends a session's output to a text file, batched. */
export class SessionLog {
  private readonly path: string
  private decoder = new TextDecoder()
  private buf = ""
  private timer: number | undefined

  constructor(path: string) {
    this.path = path
  }

  writeHeader(title: string) {
    api.logAppend(this.path, `\n===== ${title} · ${new Date().toLocaleString()} =====\n`).catch(() => {})
  }

  push(bytes: Uint8Array) {
    this.buf += this.decoder.decode(bytes, { stream: true })
    if (!this.timer) this.timer = window.setTimeout(() => this.flush(), 500)
  }

  private flush(final = false) {
    this.timer = undefined
    let text = this.buf
    let tail = ""
    // Hold back an escape sequence split across chunks.
    const cut = text.lastIndexOf("\x1b")
    if (!final && cut >= 0 && text.length - cut < 64 && !COMPLETE.test(text.slice(cut))) {
      tail = text.slice(cut)
      text = text.slice(0, cut)
    }
    // Hold back a partial line ending in \r so redraws collapse correctly.
    const lastNl = text.lastIndexOf("\n")
    if (!final && lastNl >= 0 && text.slice(lastNl).includes("\r")) {
      tail = text.slice(lastNl + 1) + tail
      text = text.slice(0, lastNl + 1)
    }
    this.buf = tail
    const plain = toPlainText(text)
    if (plain) api.logAppend(this.path, plain).catch(() => {})
  }

  close() {
    window.clearTimeout(this.timer)
    this.flush(true)
  }
}

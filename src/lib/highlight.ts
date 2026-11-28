import type { IDecoration, IMarker, Terminal } from "@xterm/xterm"

type Rule = { re: RegExp; color: "red" | "yellow" | "green" | "cyan" }

const RULES: Rule[] = [
  { re: /\b(?:error|errors|err|failed|failure|fail|fatal|panic|exception|denied|refused|critical|crit|emerg|alert|segfault|killed|oom)\b/gi, color: "red" },
  { re: /\b(?:warn|warning|warnings|deprecated|timeout|timed out|retrying)\b/gi, color: "yellow" },
  { re: /\b(?:ok|success|successful|succeeded|passed|healthy|active \(running\))\b/gi, color: "green" },
  { re: /\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b|\b[0-9a-f]{0,4}(?::[0-9a-f]{0,4}){3,7}\b/gi, color: "cyan" },
]

const MAX_DECORATIONS = 3000
const MAX_ROWS_PER_SCAN = 400

/**
 * Colors keywords (errors, warnings, IPs) in plain, uncolored output, the way
 * MobaXterm does. Only text in the default color is touched, so programs'
 * own colors win.
 */
export class Highlighter {
  private readonly term: Terminal
  private timer: number | undefined
  private mark: IMarker | null = null
  private decorations: IDecoration[] = []
  enabled = true

  constructor(term: Terminal) {
    this.term = term
  }

  schedule() {
    if (!this.enabled || this.timer) return
    this.timer = window.setTimeout(() => {
      this.timer = undefined
      this.scan()
    }, 150)
  }

  private scan() {
    const b = this.term.buffer.active
    if (b.type === "alternate") return
    const cursorRow = b.baseY + b.cursorY
    // Finished lines only; the current line may still be changing.
    const end = cursorRow - 1
    let start = this.mark && !this.mark.isDisposed ? this.mark.line + 1 : Math.max(0, end - 200)
    if (end < start) return
    if (end - start > MAX_ROWS_PER_SCAN) start = end - MAX_ROWS_PER_SCAN
    const theme = this.term.options.theme ?? {}
    const palette = { red: theme.brightRed ?? "#ff6b6b", yellow: theme.yellow ?? "#f5c451", green: theme.green ?? "#3ccf8e", cyan: theme.cyan ?? "#5fd7d7" }
    for (let r = start; r <= end; r++) {
      const line = b.getLine(r)
      if (!line) continue
      const text = line.translateToString(true)
      // Wide characters shift cell positions; skip those lines rather than mis-color.
      if (!text || /[^\x00-⹿]/.test(text)) continue
      let marker: IMarker | undefined
      for (const rule of RULES) {
        rule.re.lastIndex = 0
        for (let m = rule.re.exec(text); m; m = rule.re.exec(text)) {
          if (!m[0]) {
            rule.re.lastIndex++
            continue
          }
          const cell = line.getCell(m.index)
          if (!cell || !cell.isFgDefault() || !cell.isBgDefault()) continue
          marker ??= this.term.registerMarker(r - cursorRow)
          if (!marker) break
          const d = this.term.registerDecoration({ marker, x: m.index, width: m[0].length, foregroundColor: palette[rule.color] })
          if (d) this.decorations.push(d)
        }
      }
    }
    this.mark?.dispose()
    this.mark = this.term.registerMarker(end - cursorRow) ?? null
    if (this.decorations.length > MAX_DECORATIONS) {
      for (const d of this.decorations.splice(0, this.decorations.length - MAX_DECORATIONS)) d.dispose()
    }
  }

  clear() {
    for (const d of this.decorations) d.dispose()
    this.decorations = []
  }
}

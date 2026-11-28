import type { ILink, ILinkProvider, Terminal } from "@xterm/xterm"

/**
 * Ctrl+click on a file or folder name in the output opens it. Links are only
 * offered while Ctrl (or Cmd) is held, so plain hovering doesn't underline words.
 */

let modifierDown = false
if (typeof window !== "undefined") {
  const track = (e: KeyboardEvent) => (modifierDown = e.ctrlKey || e.metaKey)
  window.addEventListener("keydown", track, true)
  window.addEventListener("keyup", track, true)
  window.addEventListener("blur", () => (modifierDown = false))
  window.addEventListener("mousemove", (e) => (modifierDown = e.ctrlKey || e.metaKey), { passive: true, capture: true })
}

const PROMPT_RE = /^(.{0,200}?[$#%>❯»λ➜]) /
const TOKEN_RE = /[^\s'"`<>|;&(){}[\]]+/g
const PERMS = /^[-dlcbsp][-rwxsStT]{9}[.+@]?$/
const SIZE_OR_TIME = /^[\d.,:]+[KMGTPkmgtp]?i?[Bb]?$/

/** Split "src/app.ts:42:7" into the path and line. Returns null for things that aren't paths. */
export function pathFromToken(raw: string): { path: string; line?: number } | null {
  let t = raw.replace(/[,.;:!?]+$/, "")
  if (t.length < 2 || t.includes("://") || t.startsWith("-") || PERMS.test(t) || SIZE_OR_TIME.test(t)) return null
  let line: number | undefined
  const m = t.match(/^(.+?):(\d+)(?::\d+)?$/)
  if (m) {
    t = m[1]
    line = Number(m[2])
  }
  // ls -F style markers.
  t = t.replace(/(?<=[^/])[*@=|]$/, "")
  if (/^[\w~./@%+=,-]+$/.test(t) === false) return null
  return { path: t, line }
}

export function pathLinkProvider(term: Terminal, activate: (path: string, line?: number) => void, enabled: () => boolean): ILinkProvider {
  return {
    provideLinks(y, callback) {
      if (!modifierDown || !enabled()) return callback(undefined)
      const line = term.buffer.active.getLine(y - 1)
      if (!line) return callback(undefined)
      const text = line.translateToString(true)
      const skip = text.match(PROMPT_RE)?.[0].length ?? 0
      const links: ILink[] = []
      for (const m of text.matchAll(TOKEN_RE)) {
        const index = m.index ?? 0
        if (index < skip) continue
        const p = pathFromToken(m[0])
        if (!p) continue
        links.push({
          range: { start: { x: index + 1, y }, end: { x: index + m[0].length, y } },
          text: m[0],
          decorations: { underline: true, pointerCursor: true },
          activate: (e) => {
            if (e.ctrlKey || e.metaKey) activate(p.path, p.line)
          },
        })
      }
      callback(links.length ? links : undefined)
    },
  }
}

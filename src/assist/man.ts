import type { CommandSpec, OptionSpec } from "./types"

/** Strip man's overstrike formatting (`a\bA`, `_\bx`) and ANSI codes. */
export function cleanMan(text: string): string {
  return text
    .replace(/\x1b\[[0-9;]*m/g, "")
    .replace(/.\x08/g, "")
    .replace(/\r/g, "")
}

const FLAG_LINE = /^(\s{2,12})(-{1,2}[A-Za-z0-9?#@][\w-]*(?:\[?[= ]?[<[A-Za-z_][\w.|<>[\]-]*\]?)?(?:,\s*-{1,2}[A-Za-z0-9?#@][\w-]*(?:\[?[= ]?[<[A-Za-z_][\w.|<>[\]-]*\]?)?)*)(.*)$/

/** Parse a man page into a summary and options. Works with GNU and BSD layouts. */
export function parseMan(name: string, raw: string): CommandSpec | null {
  const text = cleanMan(raw)
  if (!text.trim()) return null
  const lines = text.split("\n")
  let summary = ""
  const nameIdx = lines.findIndex((l) => /^NAME\s*$/.test(l.trim()) && /^\S/.test(l))
  if (nameIdx >= 0) {
    const parts: string[] = []
    for (let i = nameIdx + 1; i < lines.length && lines[i].trim(); i++) parts.push(lines[i].trim())
    summary = parts.join(" ").replace(/^.*?\s[-–—]\s/, "").trim()
  }
  let usage = ""
  const synIdx = lines.findIndex((l) => /^SYNOPSIS\s*$/.test(l.trim()) && /^\S/.test(l))
  if (synIdx >= 0) {
    const s = lines[synIdx + 1]?.trim()
    if (s) usage = s
  }

  const options: OptionSpec[] = []
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(FLAG_LINE)
    if (!m) continue
    const indent = m[1].length
    const flagPart = m[2]
    let rest = m[3]
    const flags: string[] = []
    let arg: string | undefined
    for (const piece of flagPart.split(/,\s*/)) {
      const fm = piece.match(/^(-{1,2}[A-Za-z0-9?#@][\w-]*)(?:\[?[= ]?([<[A-Za-z_][\w.|<>[\]-]*)\]?)?$/)
      if (!fm) continue
      flags.push(fm[1])
      if (fm[2] && !arg) arg = fm[2].replace(/[<>[\]]/g, "")
    }
    if (!flags.length) continue
    // Description: same line after 2+ spaces, or following more-indented lines.
    const desc: string[] = []
    const same = rest.match(/^\s{2,}(\S.*)$/)
    if (same) desc.push(same[1].trim())
    else if (rest.trim() && !/^\s/.test(rest)) {
      // e.g. "-I PATTERN" where PATTERN didn't match the arg pattern
      rest = ""
    }
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j]
      if (!l.trim()) {
        if (desc.length) break
        continue
      }
      const ind = l.match(/^\s*/)?.[0].length ?? 0
      if (ind <= indent || FLAG_LINE.test(l)) break
      desc.push(l.trim())
      if (desc.join(" ").length > 400) break
    }
    if (!desc.length) continue
    let d = desc.join(" ").replace(/\s+/g, " ")
    const firstSentence = d.match(/^(.{20,240}?[.;])(\s|$)/)
    if (firstSentence) d = firstSentence[1]
    d = d.replace(/[.;]$/, "")
    if (!options.some((o) => o.flags.join() === flags.join())) options.push({ flags, arg, desc: d.charAt(0).toUpperCase() + d.slice(1) })
  }
  if (!summary && !options.length) return null
  return { name, summary: summary || `${name} (from the server's man page)`, usage, options }
}

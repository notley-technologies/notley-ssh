export type TokenKind = "word" | "op" | "redirect" | "comment"

export type Token = {
  /** Value with quotes and escapes removed. */
  value: string
  /** Exact source text. */
  raw: string
  start: number
  end: number
  kind: TokenKind
  /** Still inside an unterminated quote at the end of the line. */
  open?: boolean
}

const OPS = ["&&", "||", "|&", "|", ";;", ";", "&"]
const REDIRECTS = ["&>>", "&>", "2>&1", "1>&2", ">&2", "2>>", "2>", "1>>", "1>", ">>", ">|", "<<<", "<<", "<", ">"]

/** A small POSIX-ish shell tokenizer, good enough for explaining a line. */
export function tokenize(line: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  const n = line.length
  while (i < n) {
    const c = line[i]
    if (c === " " || c === "\t") {
      i++
      continue
    }
    if (c === "#" ) {
      tokens.push({ value: line.slice(i), raw: line.slice(i), start: i, end: n, kind: "comment" })
      break
    }
    const redirect = REDIRECTS.find((r) => line.startsWith(r, i))
    // `2>` only counts as a redirect at the start of a word.
    if (redirect) {
      tokens.push({ value: redirect, raw: redirect, start: i, end: i + redirect.length, kind: "redirect" })
      i += redirect.length
      continue
    }
    const op = OPS.find((o) => line.startsWith(o, i))
    if (op) {
      tokens.push({ value: op, raw: op, start: i, end: i + op.length, kind: "op" })
      i += op.length
      continue
    }
    // A word: runs until unquoted whitespace or an operator.
    const start = i
    let value = ""
    let open = false
    while (i < n) {
      const ch = line[i]
      if (ch === " " || ch === "\t") break
      if (ch === "|" || ch === ";" || ch === "&" || ch === "<" || ch === ">") break
      if (ch === "\\" && i + 1 < n) {
        value += line[i + 1]
        i += 2
        continue
      }
      if (ch === "'" || ch === '"') {
        const q = ch
        i++
        let closed = false
        while (i < n) {
          if (line[i] === q) {
            closed = true
            i++
            break
          }
          if (q === '"' && line[i] === "\\" && i + 1 < n) {
            value += line[i + 1]
            i += 2
            continue
          }
          value += line[i]
          i++
        }
        if (!closed) open = true
        continue
      }
      if (ch === "$" && line[i + 1] === "(") {
        // Keep command substitutions as one word.
        let depth = 0
        while (i < n) {
          if (line[i] === "(") depth++
          if (line[i] === ")") {
            depth--
            if (depth === 0) {
              value += line[i]
              i++
              break
            }
          }
          value += line[i]
          i++
        }
        continue
      }
      value += ch
      i++
    }
    tokens.push({ value, raw: line.slice(start, i), start, end: i, kind: "word", open })
  }
  return tokens
}

/** Split tokens into simple commands at operators. */
export function segments(tokens: Token[]): { tokens: Token[]; op?: Token }[] {
  const out: { tokens: Token[]; op?: Token }[] = []
  let cur: Token[] = []
  for (const t of tokens) {
    if (t.kind === "op") {
      out.push({ tokens: cur, op: t })
      cur = []
    } else if (t.kind !== "comment") {
      cur.push(t)
    }
  }
  out.push({ tokens: cur })
  return out
}

export function quote(s: string): string {
  if (/^[\w@%+=:,./-]+$/.test(s)) return s
  return `'${s.replace(/'/g, `'\\''`)}'`
}

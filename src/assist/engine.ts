import { commands } from "./db"
import { quote, segments, tokenize, type Token } from "./tokenize"
import type { CommandSpec, OptionSpec } from "./types"

// ---------- lookup ----------

let index: Map<string, CommandSpec> | null = null
function db(): Map<string, CommandSpec> {
  if (!index) {
    index = new Map()
    for (const c of commands) {
      index.set(c.name, c)
      for (const a of c.aliases ?? []) if (!index.has(a)) index.set(a, c)
    }
  }
  return index
}

export function lookup(name: string): CommandSpec | undefined {
  return db().get(name) ?? db().get(name.split("/").pop() ?? name)
}

export function commandNames(): string[] {
  return [...db().keys()]
}

/** Man pages fetched from the server, per command. Set by the session. */
export type RemoteContext = {
  commands: Set<string> | null
  man: Map<string, CommandSpec | null>
}

function resolve(name: string, remote?: RemoteContext): CommandSpec | undefined {
  return lookup(name) ?? remote?.man.get(name) ?? undefined
}

const SHELL_BUILTINS = new Set(
  "alias bg bind break builtin caller cd command compgen complete continue declare dirs disown echo enable eval exec exit export false fc fg getopts hash help history jobs kill let local logout mapfile popd printf pushd pwd read readarray readonly return set shift shopt source suspend test times trap true type typeset ulimit umask unalias unset wait . [ [[ ]] { } if then else elif fi for while until do done case esac function select time coproc".split(
    " "
  )
)

const WRAPPERS: Record<string, { valueFlags: string[]; desc: string }> = {
  sudo: { valueFlags: ["-u", "-g", "-C", "-h", "-p", "-U", "-r", "-t"], desc: "Run the rest of the line as another user (root by default)" },
  doas: { valueFlags: ["-u", "-C"], desc: "Run the rest of the line as another user (root by default)" },
  time: { valueFlags: ["-f", "-o"], desc: "Run the command and report how long it took" },
  nohup: { valueFlags: [], desc: "Keep the command running after you log out" },
  nice: { valueFlags: ["-n"], desc: "Run the command with a lower (or higher) CPU priority" },
  ionice: { valueFlags: ["-c", "-n", "-p"], desc: "Run the command with a different disk I/O priority" },
  env: { valueFlags: ["-u", "-C", "-S"], desc: "Run the command with a modified environment" },
  exec: { valueFlags: ["-a"], desc: "Replace the shell with the command" },
  command: { valueFlags: [], desc: "Run the command, skipping shell functions and aliases" },
  builtin: { valueFlags: [], desc: "Run a shell builtin, skipping functions" },
  timeout: { valueFlags: ["-s", "-k", "--signal", "--kill-after"], desc: "Run the command, and stop it if it runs too long" },
  watch: { valueFlags: ["-n", "-d", "--interval"], desc: "Re-run the command every few seconds and show the output" },
  xargs: { valueFlags: ["-n", "-I", "-P", "-d", "-L", "-s", "-a", "-E"], desc: "Build and run a command from lines of input" },
  strace: { valueFlags: ["-e", "-o", "-p", "-s"], desc: "Trace the system calls a command makes" },
  stdbuf: { valueFlags: ["-i", "-o", "-e"], desc: "Run the command with different stream buffering" },
}

// ---------- explain ----------

export type PartRole =
  | "command"
  | "subcommand"
  | "option"
  | "value"
  | "arg"
  | "operator"
  | "redirect"
  | "env"
  | "wrapper"
  | "unknown-option"
  | "unknown-command"
  | "comment"

export type Part = {
  start: number
  end: number
  text: string
  role: PartRole
  title: string
  desc: string
  /** For commands and subcommands: the spec, so the UI can show the full reference. */
  spec?: CommandSpec
  /** The command chain, e.g. ["git", "commit"], for man lookups. */
  path?: string[]
}

const OP_DESC: Record<string, string> = {
  "|": "Pipe: send this command's output into the next one",
  "|&": "Pipe output and errors into the next command",
  "&&": "Run the next command only if this one succeeds",
  "||": "Run the next command only if this one fails",
  ";": "Then run the next command",
  "&": "Run this command in the background",
  ";;": "End of a case branch",
}

const REDIRECT_DESC: Record<string, string> = {
  ">": "Write output to a file, replacing it",
  ">|": "Write output to a file, replacing it even if noclobber is set",
  ">>": "Append output to the end of a file",
  "1>": "Write output to a file, replacing it",
  "1>>": "Append output to a file",
  "<": "Read input from a file",
  "<<": "Read input from the lines that follow (here-document)",
  "<<<": "Use the next word as input (here-string)",
  "2>": "Write errors to a file",
  "2>>": "Append errors to a file",
  "2>&1": "Send errors to the same place as output",
  "1>&2": "Send output to the error stream",
  ">&2": "Send output to the error stream",
  "&>": "Write output and errors to a file",
  "&>>": "Append output and errors to a file",
}

function findOption(specs: CommandSpec[], flag: string): OptionSpec | undefined {
  for (const s of specs) {
    const o = s.options?.find((o) => o.flags.includes(flag))
    if (o) return o
  }
  return undefined
}

function optionTitle(o: OptionSpec) {
  return o.flags.join(", ") + (o.arg ? ` ${o.arg}` : "")
}

export function explain(line: string, remote?: RemoteContext): Part[] {
  const parts: Part[] = []
  for (const seg of segments(tokenize(line))) {
    explainSegment(seg.tokens, parts, remote)
    if (seg.op) {
      parts.push({
        start: seg.op.start,
        end: seg.op.end,
        text: seg.op.raw,
        role: "operator",
        title: seg.op.raw,
        desc: OP_DESC[seg.op.value] ?? "Shell operator",
      })
    }
  }
  const comment = tokenize(line).find((t) => t.kind === "comment")
  if (comment) parts.push({ start: comment.start, end: comment.end, text: comment.raw, role: "comment", title: "#", desc: "A comment; the shell ignores it" })
  return parts
}

function explainSegment(tokens: Token[], parts: Part[], remote?: RemoteContext) {
  let i = 0
  const push = (t: Token, p: Omit<Part, "start" | "end" | "text">) => parts.push({ start: t.start, end: t.end, text: t.raw, ...p })

  // Redirects can appear anywhere; handle them as we go.
  const takeRedirect = () => {
    const t = tokens[i]
    if (t?.kind !== "redirect") return false
    push(t, { role: "redirect", title: t.raw, desc: REDIRECT_DESC[t.value] ?? "Redirect" })
    i++
    if (!t.value.endsWith("&1") && !t.value.endsWith("&2")) {
      const target = tokens[i]
      if (target?.kind === "word") {
        push(target, { role: "value", title: target.value, desc: t.value.startsWith("<") ? "Input file" : "Output file" })
        i++
      }
    }
    return true
  }

  // Environment assignments: FOO=bar cmd
  while (i < tokens.length) {
    if (takeRedirect()) continue
    const t = tokens[i]
    const m = t.value.match(/^([A-Za-z_][A-Za-z0-9_]*)=/)
    if (t.kind === "word" && m) {
      push(t, { role: "env", title: m[1], desc: `Set the environment variable ${m[1]} for this command` })
      i++
    } else break
  }

  // Wrappers (sudo, time, nohup ...), then the real command.
  while (i < tokens.length) {
    if (takeRedirect()) continue
    const t = tokens[i]
    if (t.kind !== "word") break
    const w = WRAPPERS[t.value]
    if (!w) break
    push(t, { role: "wrapper", title: t.value, desc: w.desc, spec: lookup(t.value), path: [t.value] })
    i++
    const wspec = lookup(t.value)
    while (i < tokens.length && tokens[i].kind === "word" && tokens[i].value.startsWith("-") && tokens[i].value !== "-") {
      const f = tokens[i]
      const o = wspec ? findOption([wspec], f.value.split("=")[0]) : undefined
      push(f, { role: "option", title: o ? optionTitle(o) : f.value, desc: o?.desc ?? `Option for ${t.value}` })
      i++
      if (w.valueFlags.includes(f.value) && tokens[i]?.kind === "word") {
        push(tokens[i], { role: "value", title: tokens[i].value, desc: o?.arg ? `${o.arg} for ${f.value}` : `Value for ${f.value}` })
        i++
      }
    }
    // `timeout 5s cmd`, `nice -n 5 cmd` handled; timeout's duration:
    if (t.value === "timeout" && tokens[i]?.kind === "word") {
      push(tokens[i], { role: "value", title: tokens[i].value, desc: "How long to let the command run" })
      i++
    }
    // env VAR=x cmd
    while (t.value === "env" && tokens[i]?.kind === "word" && /^[A-Za-z_]\w*=/.test(tokens[i].value)) {
      push(tokens[i], { role: "env", title: tokens[i].value.split("=")[0], desc: "Set this variable for the command" })
      i++
    }
  }

  while (takeRedirect()) {
    /* leading redirects */
  }
  const cmdTok = tokens[i]
  if (!cmdTok || cmdTok.kind !== "word") return
  i++
  const name = cmdTok.value
  const base = name.split("/").pop() ?? name
  let spec = resolve(base, remote)
  const chain: CommandSpec[] = []
  const path = [base]
  if (spec) {
    chain.unshift(spec)
    push(cmdTok, { role: "command", title: name, desc: spec.summary, spec, path: [...path] })
  } else if (name.startsWith("./") || name.startsWith("/") || name.startsWith("~/")) {
    push(cmdTok, { role: "command", title: name, desc: name.startsWith("./") ? "Run a program or script in this folder" : "Run a program by its path", path })
  } else if (SHELL_BUILTINS.has(name)) {
    push(cmdTok, { role: "command", title: name, desc: "Shell builtin", path })
  } else {
    const known = remote?.commands?.has(name)
    push(cmdTok, {
      role: known === false ? "unknown-command" : "command",
      title: name,
      desc: known === false ? "Not found on this server" : known ? "Installed on this server" : "Not in the built-in reference",
      path,
    })
  }

  let argIndex = 0
  let endOfOptions = false
  while (i < tokens.length) {
    if (takeRedirect()) continue
    const t = tokens[i]
    if (t.kind !== "word") {
      i++
      continue
    }
    const v = t.value
    // Subcommands: the first plain word, if the spec has them.
    if (!endOfOptions && spec?.subcommands?.length && !v.startsWith("-")) {
      const sub = spec.subcommands.find((s) => s.name === v || s.aliases?.includes(v))
      if (sub) {
        spec = sub
        chain.unshift(sub)
        path.push(sub.name)
        push(t, { role: "subcommand", title: path.join(" "), desc: sub.summary, spec: sub, path: [...path] })
        argIndex = 0
        i++
        continue
      }
    }
    if (!endOfOptions && v === "--") {
      push(t, { role: "option", title: "--", desc: "End of options: everything after this is a plain argument" })
      endOfOptions = true
      i++
      continue
    }
    if (!endOfOptions && v.startsWith("-") && v !== "-") {
      // The server's man page fills in options the built-in reference lacks.
      const man = remote?.man.get(path.join("-"))
      i = explainOption(tokens, i, man && !chain.includes(man) ? [...chain, man] : chain, parts, path)
      continue
    }
    const args = spec?.args ?? []
    const desc = args.length ? args[Math.min(argIndex, args.length - 1)] : "Argument"
    push(t, { role: "arg", title: v, desc: desc.charAt(0).toUpperCase() + desc.slice(1) })
    argIndex++
    i++
  }
}

function explainOption(tokens: Token[], i: number, chain: CommandSpec[], parts: Part[], path: string[]): number {
  const t = tokens[i]
  const v = t.value
  const push = (p: Omit<Part, "start" | "end" | "text">, tok = t) => parts.push({ start: tok.start, end: tok.end, text: tok.raw, ...p })
  const cmd = path.join(" ")
  const unknown = () => push({ role: "unknown-option", title: v, desc: chain.length ? `Not a known option of ${cmd}` : "Option" })
  const takeValue = (o: OptionSpec) => {
    const next = tokens[i + 1]
    if (next?.kind === "word" && (!next.value.startsWith("-") || /^-\d/.test(next.value))) {
      push({ role: "value", title: next.value, desc: `${o.arg} for ${o.flags[o.flags.length - 1]}` }, next)
      return i + 2
    }
    return i + 1
  }

  if (v.startsWith("--")) {
    const [flag, inline] = v.split(/=(.*)/s)
    const o = findOption(chain, flag)
    if (!o) {
      unknown()
      return i + 1
    }
    push({ role: "option", title: optionTitle(o), desc: o.desc + (inline !== undefined ? ` (set to ${inline || "empty"})` : "") })
    return o.arg && inline === undefined ? takeValue(o) : i + 1
  }

  // Whole-token options first: find's -name, java's -jar, -9 for kill.
  const whole = findOption(chain, v) ?? findOption(chain, v.split("=")[0])
  if (whole) {
    push({ role: "option", title: optionTitle(whole), desc: whole.desc })
    return whole.arg && !v.includes("=") ? takeValue(whole) : i + 1
  }
  if (!chain.length) {
    push({ role: "option", title: v, desc: "Option" })
    return i + 1
  }

  // Bundled short flags: -xzvf, -n5
  const descs: string[] = []
  let valueFor: OptionSpec | null = null
  let inlineValue = ""
  let bad = false
  for (let k = 1; k < v.length; k++) {
    const o = findOption(chain, `-${v[k]}`)
    if (!o) {
      bad = true
      descs.push(`-${v[k]}: unknown`)
      continue
    }
    descs.push(`-${v[k]}: ${o.desc}`)
    if (o.arg) {
      if (k + 1 < v.length) inlineValue = v.slice(k + 1)
      else valueFor = o
      break
    }
  }
  if (v.length === 2 || descs.length === 1) {
    const o = findOption(chain, v.slice(0, 2))
    if (!o) {
      unknown()
      return i + 1
    }
    push({ role: "option", title: optionTitle(o), desc: o.desc + (inlineValue ? ` (${inlineValue})` : "") })
  } else {
    push({ role: bad ? "unknown-option" : "option", title: v, desc: descs.join(" · ") + (inlineValue ? ` (${inlineValue})` : "") })
  }
  if (valueFor) return takeValue(valueFor)
  return i + 1
}

// ---------- completions ----------

export type Completion = {
  label: string
  /** Replaces the current word. */
  insert: string
  detail?: string
  kind: "history" | "command" | "option" | "subcommand"
}

export type LineContext = {
  line: string
  /** Cursor offset within `line`. */
  cursor: number
}

/** The word under the cursor and what came before it. */
function currentWord(line: string, cursor: number) {
  const before = line.slice(0, cursor)
  const m = before.match(/(\S*)$/)
  const word = m ? m[1] : ""
  return { word, wordStart: cursor - word.length, before: before.slice(0, cursor - word.length) }
}

export function complete(ctx: LineContext, history: string[], remote?: RemoteContext, limit = 12): Completion[] {
  const { line, cursor } = ctx
  const { word, before } = currentWord(line, cursor)
  const out: Completion[] = []
  const seen = new Set<string>()
  const add = (c: Completion) => {
    if (seen.has(c.insert) || out.length >= limit) return
    seen.add(c.insert)
    out.push(c)
  }

  const segs = segments(tokenize(before))
  const seg = segs[segs.length - 1]
  const words = seg.tokens.filter((t) => t.kind === "word").map((t) => t.value)
  // Skip wrappers and env assignments to find the command.
  let w = 0
  while (w < words.length && (WRAPPERS[words[w]] || /^[A-Za-z_]\w*=/.test(words[w]))) {
    w++
    while (w < words.length && words[w].startsWith("-")) w++
  }
  const cmdWords = words.slice(w)

  if (cmdWords.length === 0) {
    // Completing the command name.
    if (!word) return out
    for (const h of [...history].reverse()) {
      const first = h.split(/\s+/)[0]
      if (first.startsWith(word) && first !== word) add({ label: first, insert: first, kind: "command", detail: "from history" })
    }
    for (const n of commandNames()) {
      if (n.startsWith(word) && n !== word) add({ label: n, insert: n, kind: "command", detail: lookup(n)?.summary })
    }
    if (remote?.commands) {
      for (const n of remote.commands) if (n.startsWith(word) && n !== word) add({ label: n, insert: n, kind: "command", detail: "on this server" })
    }
    return out
  }

  // Walk subcommands.
  let spec = resolve(cmdWords[0], remote)
  const chain: CommandSpec[] = spec ? [spec] : []
  for (const cw of cmdWords.slice(1)) {
    const sub = spec?.subcommands?.find((s) => s.name === cw)
    if (sub) {
      spec = sub
      chain.unshift(sub)
    }
  }

  if (word.startsWith("-")) {
    for (const s of chain) {
      for (const o of s.options ?? []) {
        for (const f of o.flags) {
          if (f.startsWith(word) && f !== word) add({ label: f + (o.arg ? ` ${o.arg}` : ""), insert: f, kind: "option", detail: o.desc })
        }
      }
    }
    return out
  }

  if (spec?.subcommands?.length && !cmdWords.slice(1).some((cw) => spec?.subcommands?.some((s) => s.name === cw))) {
    for (const s of spec.subcommands) if (s.name.startsWith(word) && s.name !== word) add({ label: s.name, insert: s.name, kind: "subcommand", detail: s.summary })
  }
  return out
}

/** Fish-style suggestion: the rest of the most recent matching history entry. */
export function ghost(line: string, history: string[], remote?: RemoteContext): string {
  if (!line.trim() || line.length < 2) return ""
  for (let i = history.length - 1; i >= 0; i--) {
    const h = history[i]
    if (h.length > line.length && h.startsWith(line)) return h.slice(line.length)
  }
  // Otherwise complete a unique command, subcommand or long option.
  const c = complete({ line, cursor: line.length }, [], remote, 2)
  const { word } = currentWord(line, line.length)
  if (c.length === 1 && word.length >= 2 && c[0].insert.startsWith(word)) return c[0].insert.slice(word.length)
  return ""
}

// ---------- fixes ----------

export type Fix = { command: string; reason: string }

export function distance(a: string, b: string): number {
  if (a === b) return 0
  const m = a.length
  const n = b.length
  if (!m || !n) return m || n
  let prev = Array.from({ length: n + 1 }, (_, j) => j)
  let prevprev: number[] = []
  for (let i = 1; i <= m; i++) {
    const cur = [i]
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
      // Transposition counts as one edit (gti -> git).
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) cur[j] = Math.min(cur[j], prevprev[j - 2] + 1)
    }
    prevprev = prev
    prev = cur
  }
  return prev[n]
}

function closest(word: string, candidates: Iterable<string>, max: number): string | null {
  let best: string | null = null
  let bestD = Infinity
  for (const c of candidates) {
    if (Math.abs(c.length - word.length) > max) continue
    const d = distance(word, c)
    if (d < bestD || (d === bestD && best && c.length < best.length)) {
      best = c
      bestD = d
    }
  }
  return bestD <= max ? best : null
}

function maxEdits(word: string) {
  return word.length <= 3 ? 1 : word.length <= 6 ? 2 : 3
}

const COMMON_TYPOS: Record<string, string> = {
  sl: "ls",
  "cd..": "cd ..",
  ll: "ls -l",
  la: "ls -A",
  claer: "clear",
  celar: "clear",
  grpe: "grep",
  gerp: "grep",
  suod: "sudo",
  sduo: "sudo",
  pytohn: "python3",
  dokcer: "docker",
  kubeclt: "kubectl",
  sytemctl: "systemctl",
  systemclt: "systemctl",
}

/** Fix the line being typed (typos in commands, subcommands, long flags). */
export function fixLine(line: string, remote?: RemoteContext): Fix | null {
  const trimmed = line.trim()
  if (!trimmed) return null
  if (/^cd\.\.(\/|$)/.test(trimmed)) return { command: trimmed.replace(/^cd\.\./, "cd .."), reason: "cd needs a space before .." }
  const tokens = tokenize(line)
  const seg = segments(tokens)[0]
  const words = seg.tokens.filter((t) => t.kind === "word")
  let w = 0
  while (w < words.length && (WRAPPERS[words[w].value] || /^[A-Za-z_]\w*=/.test(words[w].value))) w++
  const cmd = words[w]
  if (!cmd) return null
  const name = cmd.value
  const replaceTok = (t: Token, text: string) => line.slice(0, t.start) + text + line.slice(t.end)

  if (COMMON_TYPOS[name] && !(remote?.commands?.has(name))) {
    return { command: replaceTok(cmd, COMMON_TYPOS[name]).trim(), reason: `${name} looks like a typo for ${COMMON_TYPOS[name]}` }
  }

  const isPath = name.includes("/")
  const known = remote?.commands
  const inDb = !!lookup(name)
  const exists = SHELL_BUILTINS.has(name) || inDb || (known ? known.has(name) : false)
  if (!isPath && !exists && !/^[A-Za-z_]\w*=/.test(name)) {
    const pool = known ? [...known, ...commandNames()] : commandNames()
    // Without the server's command list, only fix near-certain typos.
    const fix = closest(name, pool, known ? maxEdits(name) : name.length >= 3 ? 1 : 0)
    if (fix && fix !== name) return { command: replaceTok(cmd, fix).trim(), reason: `${name} isn't a command${known ? " on this server" : ""}` }
  }

  // Subcommand typos: git psuh, systemctl restat
  const spec = resolve(name, remote)
  const subTok = words.slice(w + 1).find((t) => !t.value.startsWith("-"))
  if (spec?.subcommands?.length && subTok && !spec.subcommands.some((s) => s.name === subTok.value || s.aliases?.includes(subTok.value))) {
    const fix = closest(subTok.value, spec.subcommands.map((s) => s.name), maxEdits(subTok.value))
    if (fix) return { command: replaceTok(subTok, fix).trim(), reason: `${name} has no ${subTok.value} command` }
  }

  // Long-option typos: --forse
  let chain: CommandSpec[] = spec ? [spec] : []
  const sub = spec?.subcommands?.find((s) => s.name === subTok?.value)
  if (sub) chain = [sub, ...chain]
  if (chain.length) {
    for (const t of words.slice(w + 1)) {
      if (!t.value.startsWith("--") || t.value === "--") continue
      const flag = t.value.split("=")[0]
      if (findOption(chain, flag)) continue
      const all = chain.flatMap((s) => s.options?.flatMap((o) => o.flags.filter((f) => f.startsWith("--"))) ?? [])
      const fix = closest(flag, all, maxEdits(flag))
      if (fix) return { command: replaceTok(t, t.value.replace(flag, fix)).trim(), reason: `${flag} isn't an option of ${chain[chain.length - 1].name}` }
    }
  }
  return null
}

const NEEDS_ROOT = [
  /permission denied/i,
  /operation not permitted/i,
  /are you root\??/i,
  /must be (run as )?root/i,
  /requires? (superuser|root)/i,
  /you need to be root/i,
  /could not open lock file/i,
  /interactive authentication required/i,
  /access denied/i,
  /only root can/i,
  /need to be superuser/i,
]

/** Fix the previous command from its output (permission errors, missing -p, ...). */
export function fixFromOutput(command: string, output: string, remote?: RemoteContext): Fix | null {
  const cmd = command.trim()
  if (!cmd || !output.trim()) return null
  const words = cmd.split(/\s+/)
  const first = words[0]
  const out = output.slice(-6000)

  // Tools that print the exact fix.
  const upstream = out.match(/git push --set-upstream \S+ \S+/)
  if (upstream) return { command: upstream[0], reason: "The branch has no upstream yet" }
  const gitSimilar = out.match(/git: '([^']+)' is not a git command[\s\S]*?most similar commands? (?:is|are)\s+(\S+)/)
  if (gitSimilar) return { command: cmd.replace(gitSimilar[1], gitSimilar[2]), reason: `${gitSimilar[1]} isn't a git command` }
  const install = out.match(/^\s*((?:sudo )?(?:apt|apt-get|dnf|yum|snap|pacman|zypper) (?:install|-S) [\w.+-]+)/m)
  if (install && /not found|not installed/i.test(out)) return { command: install[1], reason: `${first} isn't installed` }
  const keyPerms = out.match(/Permissions 0\d{3} for '([^']+)' are too open/)
  if (keyPerms) return { command: `chmod 600 ${quote(keyPerms[1])}`, reason: "SSH refuses private keys that others can read" }

  if (/command not found|not found$/im.test(out)) {
    const map: Record<string, string> = { python: "python3", pip: "pip3", vim: "vi", ifconfig: "ip addr", netstat: "ss -tulpn", service: "systemctl" }
    if (map[first]) return { command: [map[first], ...words.slice(1)].join(" "), reason: `${first} isn't installed; ${map[first].split(" ")[0]} usually is` }
    const typo = fixLine(cmd, remote)
    if (typo) return typo
  }

  if (/docker daemon socket/i.test(out) && /permission denied/i.test(out) && first !== "sudo")
    return { command: `sudo ${cmd}`, reason: "Your user can't reach Docker. Add it to the docker group to stop needing sudo" }

  if (first !== "sudo" && NEEDS_ROOT.some((r) => r.test(out)) && !/publickey|ssh:/i.test(out))
    return { command: `sudo ${cmd}`, reason: "That needed admin rights" }

  if (first === "mkdir" && /no such file or directory/i.test(out) && !words.includes("-p"))
    return { command: `mkdir -p ${words.slice(1).join(" ")}`, reason: "Create the missing parent folders too" }
  if (first === "rm" && /is a directory/i.test(out)) return { command: `rm -r ${words.slice(1).join(" ")}`, reason: "Removing a folder needs -r" }
  if ((first === "cp" || first === "scp") && /omitting directory|not a regular file/i.test(out))
    return { command: `${first} -r ${words.slice(1).join(" ")}`, reason: "Copying a folder needs -r" }
  if ((first === "cat" || first === "less" || first === "head" || first === "tail") && /is a directory/i.test(out))
    return { command: `ls -la ${words.slice(1).join(" ")}`, reason: "That's a folder; list it instead" }
  if (first === "cd" && /no such file or directory/i.test(out)) {
    const target = words[1]
    if (target && remote) return null
  }
  if (first === "git" && /not a git repository/i.test(out) && words[1] !== "init")
    return { command: "git init", reason: "This folder isn't a git repository yet" }
  if (/unrecognized option '(--[\w-]+)'|unknown option:? '?(--?[\w-]+)/i.test(out)) {
    const typo = fixLine(cmd, remote)
    if (typo) return typo
  }
  return null
}

/** Quick lookups for the reference fly-out. */
export function describeOption(spec: CommandSpec, flag: string): OptionSpec | undefined {
  return findOption([spec], flag)
}

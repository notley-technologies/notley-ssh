import { segments, tokenize } from "@/assist/tokenize"

/** Normalize a POSIX path. Keeps a leading "~" when the home folder isn't known. */
export function normalize(path: string): string {
  const tilde = path === "~" || path.startsWith("~/")
  const abs = path.startsWith("/")
  const body = tilde ? path.slice(1) : path
  const out: string[] = []
  for (const seg of body.split("/")) {
    if (!seg || seg === ".") continue
    if (seg === "..") {
      if (out.length && out[out.length - 1] !== "..") out.pop()
      else if (!abs && !tilde) out.push("..")
      continue
    }
    out.push(seg)
  }
  const joined = out.join("/")
  if (tilde) return joined ? `~/${joined}` : "~"
  return abs ? `/${joined}` : joined || "."
}

export function expandHome(path: string, home: string | null): string {
  if (!home) return path
  if (path === "~") return home
  if (path.startsWith("~/")) return normalize(`${home}/${path.slice(2)}`)
  return path
}

export function joinPath(base: string, rel: string): string {
  if (rel.startsWith("/") || rel === "~" || rel.startsWith("~/")) return normalize(rel)
  return normalize(`${base.replace(/\/$/, "")}/${rel}`)
}

export function parentOf(path: string): string {
  if (path === "/" || path === "~") return path
  return normalize(`${path}/..`)
}

export function baseName(path: string): string {
  return path.replace(/\/+$/, "").split("/").pop() || path
}

/**
 * Work out where a command line leaves the shell, from cd / pushd / popd.
 * Returns undefined when the line doesn't change directory, or null when it
 * does but we can't tell where (variables, ~user, subshells).
 */
export function cdTarget(
  line: string,
  state: { cwd: string; prev: string | null; stack: string[] }
): { cwd: string; prev: string | null; stack: string[] } | null | undefined {
  let { cwd, prev } = state
  const stack = [...state.stack]
  let changed = false
  for (const seg of segments(tokenize(line))) {
    const words = seg.tokens.filter((t) => t.kind === "word")
    if (!words.length) continue
    let i = 0
    while (i < words.length && (words[i].value === "builtin" || words[i].value === "command")) i++
    const cmd = words[i]?.value
    if (cmd !== "cd" && cmd !== "pushd" && cmd !== "popd") continue
    changed = true
    const args = words.slice(i + 1).filter((w) => !/^-[LPe@]+$/.test(w.value) && w.value !== "--")
    const raw = args[0]?.raw ?? ""
    if (/[$`*?]/.test(raw) || /^~[^/]/.test(args[0]?.value ?? "")) return null
    let next: string
    if (cmd === "popd") {
      const top = stack.pop()
      if (!top) return null
      next = top
    } else if (!args.length) {
      if (cmd === "pushd") return null
      next = "~"
    } else if (args[0].value === "-") {
      if (!prev) return null
      next = prev
    } else {
      next = joinPath(cwd, args[0].value)
    }
    if (cmd === "pushd") stack.push(cwd)
    prev = cwd
    cwd = next
  }
  return changed ? { cwd, prev, stack } : undefined
}

const PROMPT_PATHS = [
  // user@host:~/dir$   (Debian, Ubuntu, Alpine)
  /:(~(?:\/\S*)?|\/\S*?)\s?[$#]\s?$/,
  // [user@host ~/dir]$, ~/dir ❯, /srv/app %
  /(?:^|[\s[(])(~(?:\/[^\s\]\)]*)?|\/[^\s\]\)]*)[\])]?\s*[$#%>❯»λ➜]\s?$/,
]

/** Pull a working directory out of a prompt, if it shows a full or ~ path. */
export function cwdFromPrompt(prompt: string): string | null {
  const p = prompt.replace(/\s+$/, " ")
  for (const re of PROMPT_PATHS) {
    const m = p.match(re)
    if (m) return normalize(m[1])
  }
  return null
}

export const CD_FAILED = /(cd|pushd|popd):.*(no such file|not a directory|permission denied|can't cd|directory stack empty)|no such file or directory/i

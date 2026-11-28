import { CornerDownLeft, History, Search, X } from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import { create } from "zustand"
import { toast } from "sonner"
import { Kbd } from "@/components/ui/kbd"
import { localShells } from "@/lib/actions"
import { api } from "@/lib/api"
import { getSession } from "@/lib/session"
import { useApp } from "@/lib/store"
import { cn } from "@/lib/utils"

const useHistorySearch = create<{ sessionId: string | null }>(() => ({ sessionId: null }))

export function openHistorySearch(sessionId: string) {
  useHistorySearch.setState({ sessionId })
}

type Item = { command: string; hostKey: string; label: string; rank: number }

/** Search every command you've run, on this host or all of them. */
export function HistorySearch({ sessionId }: { sessionId: string }) {
  const open = useHistorySearch((s) => s.sessionId === sessionId)
  const [all, setAll] = useState<[string, string[]][]>([])
  const [shellNames, setShellNames] = useState<Record<string, string>>({})
  const [q, setQ] = useState("")
  const [everywhere, setEverywhere] = useState(false)
  const [index, setIndex] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const hosts = useApp((s) => s.hosts)
  const session = getSession(sessionId)
  const here = session?.hostKey

  useEffect(() => {
    if (!open) return
    setQ(session?.currentLine().trim() ?? "")
    setIndex(0)
    api.historyAll().then(setAll).catch(() => setAll([]))
    localShells().then((s) => setShellNames(Object.fromEntries(s.map((x) => [`local:${x.id}`, x.name]))))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const label = (key: string) => hosts.find((h) => h.id === key)?.name ?? shellNames[key] ?? key

  const items = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean)
    const out: Item[] = []
    const seen = new Set<string>()
    // Newest first; this host before others.
    const sources = [...all].sort(([a], [b]) => (a === here ? -1 : b === here ? 1 : 0))
    for (const [key, cmds] of sources) {
      if (!everywhere && key !== here) continue
      for (let i = cmds.length - 1; i >= 0; i--) {
        const c = cmds[i]
        const lc = c.toLowerCase()
        if (words.length && !words.every((w) => lc.includes(w))) continue
        const dedupe = everywhere ? c : `${key}\n${c}`
        if (seen.has(dedupe)) continue
        seen.add(dedupe)
        out.push({ command: c, hostKey: key, label: label(key), rank: (key === here ? 1e6 : 0) + i })
        if (out.length > 300) break
      }
    }
    if (words.length) out.sort((a, b) => Number(b.command.toLowerCase().startsWith(words[0])) - Number(a.command.toLowerCase().startsWith(words[0])) || b.rank - a.rank)
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all, q, everywhere, here, hosts, shellNames])

  useEffect(() => setIndex(0), [q, everywhere])
  useEffect(() => {
    list.current?.querySelector(`[data-i="${index}"]`)?.scrollIntoView({ block: "nearest" })
  }, [index])

  if (!open || !session) return null
  const close = () => {
    useHistorySearch.setState({ sessionId: null })
    session.focus()
  }
  const pick = (item: Item | undefined, run: boolean) => {
    if (!item) return
    session.applyFix(item.command, false)
    if (run) {
      if (session.target.production) toast("Inserted. Press Enter to run it on this production host.")
      else session.send("\r")
    }
    close()
  }

  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-0 z-[45] flex justify-center p-3">
      <div className="pointer-events-auto flex max-h-[65%] w-full max-w-2xl flex-col rounded-lg border bg-popover shadow-2xl">
        <div className="flex items-center gap-2 border-b px-3">
          <Search className="size-4 text-muted-foreground" />
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") close()
              else if (e.key === "ArrowDown") {
                e.preventDefault()
                setIndex((i) => Math.min(items.length - 1, i + 1))
              } else if (e.key === "ArrowUp") {
                e.preventDefault()
                setIndex((i) => Math.max(0, i - 1))
              } else if (e.key === "Enter") {
                e.preventDefault()
                pick(items[index], e.ctrlKey || e.metaKey)
              }
            }}
            placeholder="Search command history"
            className="h-11 flex-1 bg-transparent text-sm outline-none"
            spellCheck={false}
          />
          <div className="flex gap-0.5 rounded-md bg-muted p-0.5 text-xs">
            <button onClick={() => setEverywhere(false)} className={cn("rounded-sm px-2 py-0.5 text-muted-foreground", !everywhere && "bg-background text-foreground")}>
              This host
            </button>
            <button onClick={() => setEverywhere(true)} className={cn("rounded-sm px-2 py-0.5 text-muted-foreground", everywhere && "bg-background text-foreground")}>
              All hosts
            </button>
          </div>
          <button aria-label="Close" onClick={close} className="grid size-6 place-items-center rounded-sm text-muted-foreground hover:bg-muted">
            <X className="size-3.5" />
          </button>
        </div>
        <div ref={list} className="min-h-0 flex-1 overflow-y-auto p-1">
          {items.length === 0 && (
            <p className="flex items-center justify-center gap-2 p-6 text-sm text-muted-foreground">
              <History className="size-4" /> {q ? "Nothing matches." : "No history here yet."}
            </p>
          )}
          {items.map((it, i) => (
            <button
              key={it.hostKey + it.command}
              data-i={i}
              onMouseMove={() => i !== index && setIndex(i)}
              onClick={() => pick(it, false)}
              className={cn("flex w-full items-center gap-3 rounded-sm px-2 py-1.5 text-left", i === index && "bg-muted")}
            >
              <span className="min-w-0 flex-1 truncate font-mono text-sm">{it.command}</span>
              {everywhere && <span className="shrink-0 truncate text-xs text-muted-foreground">{it.label}</span>}
              {i === index && <CornerDownLeft className="size-3.5 shrink-0 text-muted-foreground" />}
            </button>
          ))}
        </div>
        <div className="flex gap-3 border-t px-3 py-1.5 text-xs text-muted-foreground">
          <span>
            <Kbd>Enter</Kbd> insert
          </span>
          <span>
            <Kbd>Ctrl+Enter</Kbd> run
          </span>
          <span>
            <Kbd>Esc</Kbd> close
          </span>
          <span className="ml-auto">History is stored encrypted in the vault</span>
        </div>
      </div>
    </div>
  )
}

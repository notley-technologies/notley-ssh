import { Check, ChevronRight, CircleAlert, CircleCheck, CircleDashed, Copy, Play, Plug, Search, ShieldAlert, Square, SquareCode } from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import { create } from "zustand"
import { SelectMenu } from "@/components/notley/select-menu"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { connectHost } from "@/lib/actions"
import { api, errorMessage, type Host, type HostRun, type Snippet } from "@/lib/api"
import { copyText } from "@/lib/clipboard"
import { useApp } from "@/lib/store"
import { cn } from "@/lib/utils"

type RowState = { status: "queued" | "running" | "done"; result?: HostRun }

/** Kept outside the page so a run survives switching views. */
const useFleet = create<{
  selected: string[]
  command: string
  timeout: number
  runId: string | null
  rows: Record<string, RowState>
  order: string[]
  error: string | null
}>(() => ({ selected: [], command: "", timeout: 60, runId: null, rows: {}, order: [], error: null }))

const set = (p: Partial<ReturnType<typeof useFleet.getState>>) => useFleet.setState(p)

function run(hosts: Host[]) {
  const s = useFleet.getState()
  const ids = s.selected.filter((id) => hosts.some((h) => h.id === id))
  if (!ids.length || !s.command.trim()) return
  const runId = crypto.randomUUID()
  set({ runId, error: null, order: ids, rows: Object.fromEntries(ids.map((id) => [id, { status: "queued" } as RowState])) })
  api
    .fleetRun(ids, s.command, runId, s.timeout, (e) => {
      if (useFleet.getState().runId !== runId) return
      const rows = { ...useFleet.getState().rows }
      if (e.type === "started") rows[e.hostId] = { status: "running" }
      else if (e.type === "finished") rows[e.result.hostId] = { status: "done", result: e.result }
      else {
        // Hosts that never started were cancelled.
        for (const id of Object.keys(rows)) if (rows[id].status !== "done") rows[id] = { status: "done", result: { hostId: id, stdout: "", stderr: "", error: "Cancelled", millis: 0 } }
        set({ rows, runId: null })
        return
      }
      set({ rows })
    })
    .catch((e) => set({ error: errorMessage(e), runId: null }))
}

const ok = (r?: HostRun) => !!r && !r.error && r.code === 0

/** Run one command on many saved hosts at once. */
export function FleetPage() {
  const hosts = useApp((s) => s.hosts)
  const f = useFleet()
  const [q, setQ] = useState("")
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [filter, setFilter] = useState<"all" | "failed" | "ok">("all")
  const [confirmProd, setConfirmProd] = useState(false)
  const [snippets, setSnippets] = useState<Snippet[]>([])
  useEffect(() => {
    api.snippetList().then(setSnippets).catch(() => {})
  }, [])

  const byGroup = useMemo(() => {
    const n = q.trim().toLowerCase()
    const m = new Map<string, Host[]>()
    for (const h of [...hosts].sort((a, b) => a.name.localeCompare(b.name))) {
      if (n && ![h.name, h.address, h.group].some((x) => x?.toLowerCase().includes(n))) continue
      m.set(h.group || "Ungrouped", [...(m.get(h.group || "Ungrouped") ?? []), h])
    }
    return [...m.entries()].sort(([a], [b]) => (a === "Ungrouped" ? 1 : b === "Ungrouped" ? -1 : a.localeCompare(b)))
  }, [hosts, q])

  const selected = new Set(f.selected)
  const toggle = (ids: string[], on: boolean) => {
    const next = new Set(selected)
    for (const id of ids) on ? next.add(id) : next.delete(id)
    set({ selected: [...next] })
  }
  const prodSelected = hosts.filter((h) => selected.has(h.id) && h.production)
  const askers = hosts.filter((h) => selected.has(h.id) && h.auth === "ask")
  const running = !!f.runId
  const results = f.order.map((id) => ({ host: hosts.find((h) => h.id === id), row: f.rows[id] })).filter((x) => x.host)
  const done = results.filter((r) => r.row?.status === "done")
  const failed = done.filter((r) => !ok(r.row.result))
  const shown = results.filter((r) => filter === "all" || (r.row?.status === "done" && (filter === "ok" ? ok(r.row.result) : !ok(r.row.result))))
  const start = () => (prodSelected.length ? setConfirmProd(true) : run(hosts))

  return (
    <div className="flex h-full min-h-0">
      {/* Host picker */}
      <aside className="flex w-72 shrink-0 flex-col border-r bg-sidebar">
        <div className="border-b p-3">
          <h1 className="mb-2 text-base font-semibold">Run on hosts</h1>
          <div className="relative">
            <Search className="absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search hosts"
              className="h-8 w-full rounded-md border bg-background pl-7 text-sm outline-none focus:ring-2 focus:ring-ring/40"
            />
          </div>
          <div className="mt-2 flex items-center justify-between text-xs text-muted-foreground">
            <span>{selected.size} selected</span>
            <span className="flex gap-2">
              <button className="hover:text-foreground" onClick={() => toggle(byGroup.flatMap(([, l]) => l.map((h) => h.id)), true)}>
                All
              </button>
              <button className="hover:text-foreground" onClick={() => set({ selected: [] })}>
                None
              </button>
            </span>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {hosts.length === 0 && <p className="p-4 text-center text-sm text-muted-foreground">Save some hosts first.</p>}
          {byGroup.map(([g, list]) => {
            const all = list.every((h) => selected.has(h.id))
            const some = list.some((h) => selected.has(h.id))
            return (
              <div key={g} className="mb-2">
                <label className="flex items-center gap-2 px-1.5 py-1 text-xs font-medium text-muted-foreground">
                  <Checkbox checked={all ? true : some ? "indeterminate" : false} onCheckedChange={(v) => toggle(list.map((h) => h.id), !!v)} />
                  {g} <span className="ml-auto font-mono">{list.length}</span>
                </label>
                {list.map((h) => (
                  <label key={h.id} className="flex cursor-pointer items-center gap-2 rounded-sm py-1 pr-1.5 pl-6 hover:bg-sidebar-accent">
                    <Checkbox checked={selected.has(h.id)} onCheckedChange={(v) => toggle([h.id], !!v)} />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5 text-sm">
                        <span className="truncate">{h.name}</span>
                        {h.production && <span className="shrink-0 rounded-sm bg-destructive px-1 text-xs leading-4 font-semibold text-white">PROD</span>}
                      </span>
                      <span className="block truncate font-mono text-xs text-muted-foreground">{h.address}</span>
                    </span>
                  </label>
                ))}
              </div>
            )
          })}
        </div>
      </aside>

      {/* Command and results */}
      <section className="flex min-w-0 flex-1 flex-col">
        <div className="space-y-2 border-b p-4">
          <Textarea
            value={f.command}
            onChange={(e) => set({ command: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !running) start()
            }}
            placeholder="uptime && df -h /"
            rows={3}
            className="font-mono text-sm"
            spellCheck={false}
          />
          <div className="flex flex-wrap items-center gap-2">
            {snippets.length > 0 && (
              <SelectMenu
                className="h-8 w-44"
                value=""
                placeholder="Use a snippet"
                onValueChange={(id) => {
                  const s = snippets.find((x) => x.id === id)
                  if (s) set({ command: s.command })
                }}
                options={snippets.map((s) => ({ value: s.id, label: s.name }))}
              />
            )}
            <SelectMenu
              className="h-8 w-36"
              value={String(f.timeout)}
              onValueChange={(v) => set({ timeout: Number(v) })}
              options={[15, 60, 300, 1800].map((n) => ({ value: String(n), label: n < 60 ? `${n}s timeout` : `${n / 60}m timeout` }))}
            />
            <div className="flex-1" />
            {askers.length > 0 && (
              <span className="flex items-center gap-1 text-xs text-muted-foreground" title={askers.map((h) => h.name).join(", ")}>
                <CircleAlert className="size-3.5 text-signal-text" /> {askers.length} ask for a password and will be skipped
              </span>
            )}
            {running ? (
              <Button variant="outline" onClick={() => f.runId && api.fleetCancel(f.runId)}>
                <Square /> Stop
              </Button>
            ) : (
              <Popover open={confirmProd} onOpenChange={setConfirmProd}>
                <PopoverAnchor asChild>
                  <Button variant={prodSelected.length ? "destructive" : "signal"} onClick={start} disabled={!selected.size || !f.command.trim()}>
                    <Play /> Run on {selected.size} host{selected.size === 1 ? "" : "s"}
                  </Button>
                </PopoverAnchor>
                <PopoverContent align="end" className="w-80 p-3 text-sm">
                  <div className="mb-1 flex items-center gap-2 font-medium">
                    <ShieldAlert className="size-4 text-destructive" /> Includes production
                  </div>
                  <p className="mb-2 text-xs text-muted-foreground">{prodSelected.map((h) => h.name).join(", ")}</p>
                  <pre className="mb-3 max-h-24 overflow-auto rounded-sm bg-muted px-2 py-1 font-mono text-xs whitespace-pre-wrap">{f.command}</pre>
                  <div className="flex justify-end gap-2">
                    <Button size="sm" variant="ghost" onClick={() => setConfirmProd(false)}>
                      Cancel
                    </Button>
                    <Button
                      size="sm"
                      variant="destructive"
                      onClick={() => {
                        setConfirmProd(false)
                        run(hosts)
                      }}
                    >
                      Run it
                    </Button>
                  </div>
                </PopoverContent>
              </Popover>
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            Runs over SSH without a terminal, 8 hosts at a time. Hosts need a saved password, a key or your SSH agent, and a trusted host key. Ctrl+Enter runs.
          </p>
        </div>

        {f.error && <p className="border-b bg-destructive/10 px-4 py-2 text-sm text-destructive">{f.error}</p>}

        {results.length > 0 && (
          <div className="flex items-center gap-3 border-b px-4 py-2 text-xs">
            <span className="text-muted-foreground">
              {done.length}/{results.length} done · <span className="text-success">{done.length - failed.length} ok</span>
              {failed.length > 0 && <span className="text-destructive"> · {failed.length} failed</span>}
            </span>
            {running && <Spinner className="size-3.5" />}
            <div className="ml-auto flex gap-0.5 rounded-md bg-muted p-0.5">
              {(["all", "failed", "ok"] as const).map((k) => (
                <button key={k} onClick={() => setFilter(k)} className={cn("rounded-sm px-2 py-0.5 text-muted-foreground", filter === k && "bg-background text-foreground")}>
                  {k === "all" ? "All" : k === "ok" ? "Succeeded" : "Failed"}
                </button>
              ))}
            </div>
            <Button
              size="xs"
              variant="ghost"
              onClick={() =>
                copyText(
                  results
                    .map((r) => `=== ${r.host!.name} (${r.row?.result?.error ?? `exit ${r.row?.result?.code ?? "?"}`})\n${r.row?.result?.stdout ?? ""}${r.row?.result?.stderr ?? ""}`)
                    .join("\n")
                )
              }
            >
              <Copy /> Copy all
            </Button>
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto">
          {results.length === 0 && (
            <div className="grid h-full place-items-center p-8 text-center text-sm text-muted-foreground">
              <div>
                <SquareCode className="mx-auto mb-3 size-6" />
                Choose hosts on the left, type a command, and run it everywhere at once.
              </div>
            </div>
          )}
          {shown.map(({ host, row }) => {
            const r = row?.result
            const expanded = open.has(host!.id)
            const firstLine = (r?.error ?? (r?.stdout || r?.stderr || "").trim().split("\n")[0]) || ""
            return (
              <div key={host!.id} className="border-b">
                <button
                  onClick={() => {
                    const n = new Set(open)
                    expanded ? n.delete(host!.id) : n.add(host!.id)
                    setOpen(n)
                  }}
                  className="flex w-full items-center gap-3 px-4 py-2 text-left hover:bg-muted/50"
                >
                  <ChevronRight className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", expanded && "rotate-90")} />
                  {row?.status === "queued" ? (
                    <CircleDashed className="size-4 shrink-0 text-muted-foreground" />
                  ) : row?.status === "running" ? (
                    <Spinner className="size-4 shrink-0" />
                  ) : ok(r) ? (
                    <CircleCheck className="size-4 shrink-0 text-success" />
                  ) : (
                    <CircleAlert className="size-4 shrink-0 text-destructive" />
                  )}
                  <span className="w-40 shrink-0 truncate text-sm">{host!.name}</span>
                  <span className="w-16 shrink-0 font-mono text-xs text-muted-foreground">{r ? (r.error ? "error" : `exit ${r.code ?? "?"}`) : ""}</span>
                  <span className="w-14 shrink-0 text-right font-mono text-xs text-muted-foreground">{r ? `${(r.millis / 1000).toFixed(1)}s` : ""}</span>
                  <span className={cn("min-w-0 flex-1 truncate font-mono text-xs", r?.error ? "text-destructive" : "text-muted-foreground")}>{firstLine}</span>
                </button>
                {expanded && r && (
                  <div className="space-y-2 bg-muted/30 px-4 pt-1 pb-3 pl-11">
                    {r.error && <p className="text-sm text-destructive">{r.error}</p>}
                    {r.stdout && <pre className="selectable max-h-80 overflow-auto rounded-md bg-background p-2 font-mono text-xs whitespace-pre-wrap">{r.stdout}</pre>}
                    {r.stderr && <pre className="selectable max-h-60 overflow-auto rounded-md bg-background p-2 font-mono text-xs whitespace-pre-wrap text-destructive">{r.stderr}</pre>}
                    {!r.error && !r.stdout && !r.stderr && <p className="text-xs text-muted-foreground">No output.</p>}
                    <div className="flex gap-2">
                      <Button size="xs" variant="outline" onClick={() => copyText(r.stdout + r.stderr)}>
                        <Copy /> Copy
                      </Button>
                      <Button size="xs" variant="ghost" onClick={() => connectHost(host!, "tab")}>
                        <Plug /> Open terminal
                      </Button>
                      {ok(r) && (
                        <span className="flex items-center gap-1 text-xs text-success">
                          <Check className="size-3.5" /> succeeded
                        </span>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </section>
    </div>
  )
}

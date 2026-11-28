import { BookOpen, Download, Search } from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import { create } from "zustand"
import { lookup } from "@/assist/engine"
import type { CommandSpec } from "@/assist/types"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Spinner } from "@/components/ui/spinner"
import { getSession } from "@/lib/session"

type RefState = { open: boolean; sessionId: string | null; path: string[]; spec: CommandSpec | null }
const useReference = create<RefState>(() => ({ open: false, sessionId: null, path: [], spec: null }))

export function openReference(sessionId: string, path: string[], spec?: CommandSpec) {
  let s = spec ?? null
  if (!s) {
    let cur = lookup(path[0])
    for (const p of path.slice(1)) cur = cur?.subcommands?.find((x) => x.name === p)
    s = cur ?? null
  }
  useReference.setState({ open: true, sessionId, path, spec: s })
}

/** The "man" fly-out: everything known about a command, plus the server's own man page. */
export function ReferenceFlyout() {
  const { open, sessionId, path, spec } = useReference()
  const [filter, setFilter] = useState("")
  const [man, setMan] = useState<CommandSpec | null>(null)
  const [loading, setLoading] = useState(false)
  const [tried, setTried] = useState(false)

  useEffect(() => {
    setFilter("")
    setMan(null)
    setTried(false)
  }, [path.join(" ")])

  const loadMan = async () => {
    const s = getSession(sessionId)
    if (!s) return
    setLoading(true)
    const r = await s.loadMan(path)
    setMan(r)
    setTried(true)
    setLoading(false)
  }

  useEffect(() => {
    // Commands missing from the built-in reference: go straight to the man page.
    if (open && !spec && sessionId && !tried) loadMan()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, spec, sessionId])

  const options = useMemo(() => {
    const all = [...(spec?.options ?? [])]
    for (const o of man?.options ?? []) if (!all.some((a) => a.flags.some((f) => o.flags.includes(f)))) all.push({ ...o })
    const q = filter.trim().toLowerCase()
    return q ? all.filter((o) => o.flags.join(" ").toLowerCase().includes(q) || o.desc.toLowerCase().includes(q)) : all
  }, [spec, man, filter])

  const title = path.join(" ")
  const summary = spec?.summary ?? man?.summary
  return (
    <Sheet open={open} onOpenChange={(o) => useReference.setState({ open: o })}>
      <SheetContent side="left" className="w-[440px] gap-0 sm:max-w-[440px]">
        <SheetHeader className="border-b">
          <SheetTitle className="flex items-center gap-2 font-mono">
            <BookOpen className="size-4" /> {title}
          </SheetTitle>
          <SheetDescription>{summary ?? "Not in the built-in reference."}</SheetDescription>
          {(spec?.usage || man?.usage) && (
            <code className="selectable mt-2 block rounded-sm bg-muted px-2 py-1 font-mono text-xs">{spec?.usage || man?.usage}</code>
          )}
          {spec?.needsRoot && (
            <Badge variant="outline" className="mt-2 w-fit">
              Usually needs sudo
            </Badge>
          )}
        </SheetHeader>
        <div className="flex items-center gap-2 border-b p-3">
          <div className="relative flex-1">
            <Search className="absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter options" className="h-8 pl-7" />
          </div>
          {sessionId && (
            <Button variant="outline" size="sm" onClick={loadMan} disabled={loading || !!man}>
              {loading ? <Spinner /> : <Download />}
              {man ? "Man page loaded" : "Server man page"}
            </Button>
          )}
        </div>
        <ScrollArea className="min-h-0 flex-1">
          <div className="p-3">
            {spec?.subcommands?.length ? (
              <section className="mb-4">
                <h3 className="mb-2 text-xs font-medium text-muted-foreground">Commands</h3>
                <div className="grid gap-1">
                  {spec.subcommands.map((s) => (
                    <button
                      key={s.name}
                      onClick={() => sessionId && openReference(sessionId, [...path, s.name], s)}
                      className="flex items-baseline gap-3 rounded-sm px-2 py-1 text-left text-sm hover:bg-muted"
                    >
                      <code className="w-28 shrink-0 font-mono text-sm">{s.name}</code>
                      <span className="text-muted-foreground">{s.summary}</span>
                    </button>
                  ))}
                </div>
              </section>
            ) : null}
            {spec?.args?.length ? (
              <section className="mb-4">
                <h3 className="mb-2 text-xs font-medium text-muted-foreground">Arguments</h3>
                <ol className="list-inside list-decimal space-y-0.5 px-2 text-sm text-muted-foreground">
                  {spec.args.map((a, i) => (
                    <li key={i}>{a}</li>
                  ))}
                </ol>
              </section>
            ) : null}
            <section>
              <h3 className="mb-2 text-xs font-medium text-muted-foreground">
                Options {options.length ? `(${options.length})` : ""}
              </h3>
              {options.length === 0 && (
                <p className="px-2 text-sm text-muted-foreground">
                  {loading ? "Loading…" : tried && !man ? "The server has no man page for this command." : "No options listed."}
                </p>
              )}
              <dl className="grid gap-2">
                {options.map((o, i) => (
                  <div key={i} className="rounded-sm px-2 py-1 hover:bg-muted/60">
                    <dt className="font-mono text-sm">
                      {o.flags.join(", ")}
                      {o.arg && <span className="text-muted-foreground"> {o.arg}</span>}
                    </dt>
                    <dd className="text-sm text-muted-foreground">{o.desc}</dd>
                  </div>
                ))}
              </dl>
            </section>
          </div>
        </ScrollArea>
      </SheetContent>
    </Sheet>
  )
}

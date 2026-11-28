import { ChevronDown, ChevronUp, X } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { getSession } from "@/lib/session"
import { findRequests } from "@/lib/shortcuts"
import { useSettings } from "@/lib/settings"

export function FindBar({ sessionId, paneId }: { sessionId: string; paneId: string }) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState("")
  const input = useRef<HTMLInputElement>(null)
  const accent = useSettings((s) => s.theme().ui.accent)

  useEffect(() => {
    const onFind = (e: Event) => {
      if ((e as CustomEvent).detail !== paneId) return
      setOpen(true)
      requestAnimationFrame(() => input.current?.select())
    }
    findRequests.addEventListener("find", onFind)
    return () => findRequests.removeEventListener("find", onFind)
  }, [paneId])

  if (!open) return null
  const s = getSession(sessionId)
  const opts = {
    decorations: { matchOverviewRuler: accent, activeMatchColorOverviewRuler: accent, activeMatchBackground: accent + "aa", matchBackground: accent + "44" },
  }
  const close = () => {
    s?.search.clearDecorations()
    setOpen(false)
    s?.focus()
  }
  return (
    <div className="absolute top-2 right-4 z-[45] flex items-center gap-1 rounded-md border bg-popover p-1 shadow-lg">
      <input
        ref={input}
        value={q}
        onChange={(e) => {
          setQ(e.target.value)
          s?.search.findNext(e.target.value, { ...opts, incremental: true })
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.shiftKey ? s?.search.findPrevious(q, opts) : s?.search.findNext(q, opts))
          if (e.key === "Escape") close()
        }}
        placeholder="Find"
        className="h-7 w-48 rounded-sm bg-transparent px-2 text-sm outline-none"
        spellCheck={false}
      />
      <button className="grid size-6 place-items-center rounded-sm hover:bg-muted" onClick={() => s?.search.findPrevious(q, opts)} aria-label="Previous">
        <ChevronUp className="size-3.5" />
      </button>
      <button className="grid size-6 place-items-center rounded-sm hover:bg-muted" onClick={() => s?.search.findNext(q, opts)} aria-label="Next">
        <ChevronDown className="size-3.5" />
      </button>
      <button className="grid size-6 place-items-center rounded-sm hover:bg-muted" onClick={close} aria-label="Close">
        <X className="size-3.5" />
      </button>
    </div>
  )
}

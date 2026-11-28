import { Check, Search } from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import type { ModelOption } from "@/lib/api"
import { cn } from "@/lib/utils"

const SHOW = 150

/**
 * The model field: type an ID, or search the loaded list and pick from it.
 * Works for lists of a handful or several hundred models.
 */
export function ModelPicker({
  id,
  value,
  onChange,
  options,
  placeholder,
}: {
  id?: string
  value: string
  onChange: (v: string) => void
  options: ModelOption[]
  placeholder?: string
}) {
  const [query, setQuery] = useState("")
  const [active, setActive] = useState(0)
  const list = useRef<HTMLDivElement>(null)

  const matches = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    if (!words.length) return options
    return options.filter((o) => {
      const hay = `${o.id} ${o.detail ?? ""}`.toLowerCase()
      return words.every((w) => hay.includes(w))
    })
  }, [options, query])

  useEffect(() => setActive(0), [query, options])
  useEffect(() => {
    list.current?.querySelector(`[data-i="${active}"]`)?.scrollIntoView({ block: "nearest" })
  }, [active])

  const shown = matches.slice(0, SHOW)
  const pick = (o: ModelOption | undefined) => {
    if (!o) return
    onChange(o.id)
    setQuery("")
  }

  if (!options.length) {
    return (
      <input
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        spellCheck={false}
        className="h-8 w-full rounded-md border border-input bg-transparent px-2.5 font-mono text-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
      />
    )
  }

  return (
    <div className="overflow-hidden rounded-md border border-input focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50">
      <div className="flex items-center gap-2 border-b px-2.5">
        <Search className="size-3.5 shrink-0 text-muted-foreground" />
        <input
          id={id}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault()
              setActive((i) => Math.min(shown.length - 1, i + 1))
            } else if (e.key === "ArrowUp") {
              e.preventDefault()
              setActive((i) => Math.max(0, i - 1))
            } else if (e.key === "Enter") {
              e.preventDefault()
              // Nothing matches: use what was typed as the ID.
              if (shown.length) pick(shown[active])
              else if (query.trim()) {
                onChange(query.trim())
                setQuery("")
              }
            }
          }}
          placeholder={`Search ${options.length.toLocaleString()} models, or type an ID`}
          spellCheck={false}
          autoComplete="off"
          className="h-8 min-w-0 flex-1 bg-transparent font-mono text-xs outline-none"
        />
        <span className="shrink-0 text-xs text-muted-foreground">
          {query ? `${matches.length.toLocaleString()} of ${options.length.toLocaleString()}` : options.length.toLocaleString()}
        </span>
      </div>
      <div ref={list} role="listbox" className="max-h-56 overflow-y-auto p-1">
        {shown.map((o, i) => (
          <button
            key={o.id}
            type="button"
            role="option"
            aria-selected={o.id === value}
            data-i={i}
            onMouseMove={() => i !== active && setActive(i)}
            onClick={() => pick(o)}
            className={cn("flex w-full items-center gap-2 rounded-sm px-2 py-1 text-left", i === active && "bg-muted")}
          >
            <span className="min-w-0 flex-1 truncate font-mono text-xs">{o.id}</span>
            {o.detail && <span className="shrink-0 truncate text-xs text-muted-foreground">{o.detail}</span>}
            {o.id === value && <Check className="size-3.5 shrink-0 text-signal-text" />}
          </button>
        ))}
        {matches.length > SHOW && <p className="px-2 py-1 text-xs text-muted-foreground">{(matches.length - SHOW).toLocaleString()} more. Keep typing to narrow it down.</p>}
        {!matches.length && (
          <p className="px-2 py-1.5 text-xs text-muted-foreground">
            Nothing matches. Press Enter to use <span className="font-mono">{query.trim()}</span> as the ID.
          </p>
        )}
      </div>
      {value && (
        <div className="border-t px-2.5 py-1.5 text-xs text-muted-foreground">
          Using <span className="font-mono text-foreground">{value}</span>
        </div>
      )}
    </div>
  )
}

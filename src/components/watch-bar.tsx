import { Bell, BellOff, X } from "lucide-react"
import { useEffect, useState } from "react"
import { create } from "zustand"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { getSession, useSessions } from "@/lib/session"

const useWatchEditor = create<{ paneId: string | null }>(() => ({ paneId: null }))
export const editWatch = (paneId: string) => useWatchEditor.setState({ paneId })

/** Set up an output alert for a pane: text or a regular expression. */
export function WatchBar({ sessionId, paneId }: { sessionId: string; paneId: string }) {
  const open = useWatchEditor((s) => s.paneId === paneId)
  const watch = useSessions((s) => s.meta[sessionId]?.watch ?? null)
  const [pattern, setPattern] = useState("")
  const [regex, setRegex] = useState(false)
  const [once, setOnce] = useState(true)
  const [error, setError] = useState("")

  useEffect(() => {
    if (!open) return
    setPattern(watch?.pattern ?? "")
    setRegex(watch?.regex ?? false)
    setOnce(watch?.once ?? true)
    setError("")
  }, [open, watch])

  if (!open) return null
  const s = getSession(sessionId)
  const close = () => {
    useWatchEditor.setState({ paneId: null })
    s?.focus()
  }
  const apply = () => {
    if (!pattern.trim()) return
    if (regex) {
      try {
        new RegExp(pattern)
      } catch {
        return setError("That isn't a valid regular expression.")
      }
    }
    s?.setWatch({ pattern, regex, once })
    close()
  }
  return (
    <div className="absolute inset-x-0 top-0 z-[45] flex justify-center p-2">
      <form
        className="flex w-full max-w-xl flex-wrap items-center gap-2 rounded-md border bg-popover p-2 text-sm shadow-lg"
        onSubmit={(e) => {
          e.preventDefault()
          apply()
        }}
      >
        <Bell className="size-4 text-muted-foreground" />
        <input
          autoFocus
          value={pattern}
          onChange={(e) => {
            setPattern(e.target.value)
            setError("")
          }}
          onKeyDown={(e) => e.key === "Escape" && close()}
          placeholder={regex ? "Regular expression, e.g. ERROR|FATAL" : "Alert when the output contains…"}
          className="h-7 min-w-40 flex-1 rounded-sm bg-background px-2 font-mono text-xs outline-none ring-1 ring-border focus:ring-ring/50"
          spellCheck={false}
        />
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Switch size="sm" checked={regex} onCheckedChange={setRegex} /> Regex
        </label>
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Switch size="sm" checked={once} onCheckedChange={setOnce} /> Only once
        </label>
        <Button type="submit" size="xs" disabled={!pattern.trim()}>
          {watch ? "Update" : "Watch"}
        </Button>
        {watch && (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() => {
              s?.setWatch(null)
              close()
            }}
          >
            <BellOff /> Stop
          </Button>
        )}
        <button type="button" aria-label="Close" onClick={close} className="grid size-6 place-items-center rounded-sm text-muted-foreground hover:bg-muted">
          <X className="size-3.5" />
        </button>
        {error && <p className="w-full text-xs text-destructive">{error}</p>}
      </form>
    </div>
  )
}

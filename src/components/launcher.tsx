import { Plug, Plus, SquareTerminal, Zap } from "lucide-react"
import { useState } from "react"
import { editHost } from "@/components/host-flyout"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { connectHost, openLocal, quickConnect } from "@/lib/actions"
import { useShells } from "@/lib/use-shells"
import { useApp } from "@/lib/store"

/** Shown in an empty pane: pick a host or type one. */
export function Launcher({ paneId }: { paneId: string }) {
  const hosts = useApp((s) => s.hosts)
  const shells = useShells()
  const [value, setValue] = useState("")
  const list = [...hosts].sort((a, b) => (b.lastUsed ?? 0) - (a.lastUsed ?? 0) || a.name.localeCompare(b.name)).slice(0, 8)
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-background bg-dots p-6">
      <div className="w-full max-w-sm space-y-4">
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (quickConnect(value, { pane: paneId })) setValue("")
          }}
          className="relative"
        >
          <Zap className="absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-signal-text" />
          <Input
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="user@host:port"
            className="h-10 bg-card pl-8 font-mono"
            spellCheck={false}
            autoComplete="off"
          />
        </form>
        {list.length > 0 && (
          <div className="overflow-hidden rounded-md border bg-card">
            {list.map((h) => (
              <button
                key={h.id}
                onClick={() => connectHost(h, { pane: paneId })}
                className="flex w-full items-center gap-2.5 border-b px-3 py-2 text-left last:border-b-0 hover:bg-muted"
              >
                <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: h.color || "var(--muted-foreground)" }} />
                <span className="truncate text-sm">{h.name}</span>
                <span className="ml-auto truncate font-mono text-xs text-muted-foreground">{h.address}</span>
                <Plug className="size-3.5 shrink-0 text-muted-foreground" />
              </button>
            ))}
          </div>
        )}
        {shells.length > 0 && (
          <div className="flex flex-wrap justify-center gap-1.5">
            {shells.map((sh) => (
              <Button key={sh.id} variant="outline" size="xs" onClick={() => openLocal(sh, { pane: paneId })}>
                <SquareTerminal /> {sh.name}
              </Button>
            ))}
          </div>
        )}
        <Button variant="ghost" size="sm" className="w-full" onClick={() => editHost()}>
          <Plus /> New host
        </Button>
      </div>
    </div>
  )
}

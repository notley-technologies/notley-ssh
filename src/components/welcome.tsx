import { KeyRound, Plus, SquareTerminal, Zap } from "lucide-react"
import { useState } from "react"
import { editHost } from "@/components/host-flyout"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Kbd } from "@/components/ui/kbd"
import { connectHost, openLocal, quickConnect } from "@/lib/actions"
import { useShells } from "@/lib/use-shells"
import { useApp } from "@/lib/store"

export function Welcome() {
  const hosts = useApp((s) => s.hosts)
  const keys = useApp((s) => s.keys)
  const shells = useShells()
  const [value, setValue] = useState("")
  const recent = [...hosts].sort((a, b) => (b.lastUsed ?? 0) - (a.lastUsed ?? 0)).slice(0, 6)
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-background bg-dots p-8">
      <div className="w-full max-w-xl">
        <h1 className="mb-1 text-display font-semibold">Connect to a server</h1>
        <p className="mb-6 text-sm text-muted-foreground">Type an address, or pick one of your saved hosts.</p>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (quickConnect(value)) setValue("")
          }}
          className="relative mb-6"
        >
          <Zap className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-signal-text" />
          <Input
            autoFocus
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="user@server.example.com:22"
            className="h-11 bg-card pl-9 font-mono text-base"
            spellCheck={false}
            autoComplete="off"
          />
        </form>
        {recent.length > 0 && (
          <div className="mb-6 grid grid-cols-2 gap-2">
            {recent.map((h) => (
              <button
                key={h.id}
                onClick={() => connectHost(h)}
                className="ticks flex items-center gap-3 rounded-md border bg-card px-3 py-2.5 text-left hover:bg-muted"
              >
                <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: h.color || "var(--muted-foreground)" }} />
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium">{h.name}</span>
                  <span className="block truncate font-mono text-xs text-muted-foreground">
                    {h.username ? `${h.username}@` : ""}
                    {h.address}
                  </span>
                </span>
              </button>
            ))}
          </div>
        )}
        {shells.length > 0 && (
          <div className="mb-6">
            <div className="mb-2 text-xs text-muted-foreground">Or open a shell on this computer</div>
            <div className="flex flex-wrap gap-2">
              {shells.map((sh) => (
                <Button key={sh.id} variant="outline" size="sm" onClick={() => openLocal(sh)}>
                  <SquareTerminal /> {sh.name}
                </Button>
              ))}
            </div>
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => editHost()}>
            <Plus /> New host
          </Button>
          <Button variant="outline" onClick={() => useApp.getState().setView("keys")}>
            <KeyRound /> {keys.length ? "Manage SSH keys" : "Add an SSH key"}
          </Button>
        </div>
        <div className="mt-8 grid grid-cols-2 gap-x-6 gap-y-1.5 text-xs text-muted-foreground">
          <span>
            <Kbd>Ctrl+Shift+T</Kbd> new tab
          </span>
          <span>
            <Kbd>Ctrl+Shift+D</Kbd> split right
          </span>
          <span>
            <Kbd>Ctrl+Space</Kbd> command suggestions
          </span>
          <span>
            <Kbd>Alt+Enter</Kbd> apply a suggested fix
          </span>
          <span>
            <Kbd>Ctrl+Shift+P</Kbd> command palette
          </span>
          <span>
            <Kbd>Ctrl+=</Kbd> / <Kbd>Ctrl+-</Kbd> zoom
          </span>
        </div>
      </div>
    </div>
  )
}

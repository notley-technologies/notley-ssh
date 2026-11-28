import { CornerDownLeft, Pencil, Plus, Search, Send, Trash2 } from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import { create } from "zustand"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { api, errorMessage, type Snippet } from "@/lib/api"
import { getSession } from "@/lib/session"
import { useApp } from "@/lib/store"

const useSnippets = create<{ open: boolean; list: Snippet[] }>(() => ({ open: false, list: [] }))

export function openSnippets() {
  useSnippets.setState({ open: true })
  api.snippetList().then((list) => useSnippets.setState({ list })).catch(() => {})
}

/** Send text to the focused terminal, or every terminal in the tab when broadcasting. */
export function sendToTerminals(text: string) {
  const app = useApp.getState()
  const tab = app.tabs.find((t) => t.id === app.activeTab)
  if (!tab) return toast("Open a terminal first")
  const targets = tab.broadcast ? tab.panes.map((p) => app.panes[p]?.sessionId) : [app.panes[tab.focused]?.sessionId]
  let sent = 0
  for (const id of targets) {
    const s = getSession(id)
    if (s && s.meta?.status === "connected") {
      s.sendGuarded(text)
      sent++
    }
  }
  if (!sent) toast("No connected terminal to send to")
  getSession(app.panes[tab.focused]?.sessionId)?.focus()
}

const blank = (): Snippet => ({ id: "", name: "", command: "", run: false })

/** Saved commands, kept in the vault since they can contain secrets. */
export function SnippetsFlyout() {
  const { open, list } = useSnippets()
  const [q, setQ] = useState("")
  const [edit, setEdit] = useState<Snippet | null>(null)
  const broadcast = useApp((s) => !!s.tabs.find((t) => t.id === s.activeTab)?.broadcast)

  useEffect(() => {
    if (!open) setEdit(null)
  }, [open])

  const filtered = useMemo(() => {
    const n = q.trim().toLowerCase()
    return n ? list.filter((s) => s.name.toLowerCase().includes(n) || s.command.toLowerCase().includes(n)) : list
  }, [list, q])

  const send = (s: Snippet) => {
    // Multi-line snippets go line by line, each with Enter, like pasting a script.
    const text = s.command.replace(/\r?\n/g, "\r") + (s.run ? "\r" : "")
    sendToTerminals(text)
    useSnippets.setState({ open: false })
  }

  const save = async () => {
    if (!edit) return
    try {
      const saved = await api.snippetSave(edit)
      useSnippets.setState({ list: [...list.filter((x) => x.id !== saved.id), saved] })
      setEdit(null)
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  return (
    <Sheet open={open} onOpenChange={(o) => useSnippets.setState({ open: o })}>
      <SheetContent side="left" className="w-[400px] gap-0 sm:max-w-[400px]">
        <SheetHeader className="border-b">
          <SheetTitle>Snippets</SheetTitle>
          <SheetDescription>{broadcast ? "Sends to every terminal in this tab (broadcast is on)." : "Click one to send it to the focused terminal."}</SheetDescription>
        </SheetHeader>
        {edit ? (
          <form
            className="flex flex-1 flex-col gap-3 overflow-y-auto p-4"
            onSubmit={(e) => {
              e.preventDefault()
              save()
            }}
          >
            <label className="space-y-1">
              <span className="text-xs text-muted-foreground">Name</span>
              <Input autoFocus value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder="Tail nginx errors" />
            </label>
            <label className="space-y-1">
              <span className="text-xs text-muted-foreground">Command</span>
              <Textarea
                rows={6}
                value={edit.command}
                onChange={(e) => setEdit({ ...edit, command: e.target.value })}
                placeholder="sudo tail -f /var/log/nginx/error.log"
                className="font-mono text-xs"
                spellCheck={false}
              />
            </label>
            <label className="flex items-center gap-2 text-sm">
              <Switch checked={edit.run} onCheckedChange={(v) => setEdit({ ...edit, run: v })} /> Press Enter after sending
            </label>
            <div className="mt-auto flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setEdit(null)}>
                Cancel
              </Button>
              <Button type="submit" disabled={!edit.command.trim()}>
                Save
              </Button>
            </div>
          </form>
        ) : (
          <>
            <div className="flex gap-2 border-b p-3">
              <div className="relative flex-1">
                <Search className="absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search snippets" className="h-8 pl-7" />
              </div>
              <Button size="sm" variant="outline" onClick={() => setEdit(blank())}>
                <Plus /> New
              </Button>
            </div>
            <div className="flex-1 overflow-y-auto p-2">
              {filtered.length === 0 && (
                <p className="p-6 text-center text-sm text-muted-foreground">
                  {list.length ? "No matches." : "Save commands you run often, and send them to one terminal or all of them."}
                </p>
              )}
              {filtered.map((s) => (
                <div key={s.id} className="group flex items-start gap-2 rounded-md px-2 py-2 hover:bg-muted">
                  <button className="min-w-0 flex-1 text-left" onClick={() => send(s)}>
                    <div className="flex items-center gap-1.5 text-sm">
                      {s.name}
                      {s.run && <CornerDownLeft className="size-3 text-muted-foreground" />}
                    </div>
                    <div className="truncate font-mono text-xs text-muted-foreground">{s.command.split("\n")[0]}</div>
                  </button>
                  <div className="flex opacity-0 group-hover:opacity-100">
                    <Button size="icon-xs" variant="ghost" aria-label="Send" onClick={() => send(s)}>
                      <Send />
                    </Button>
                    <Button size="icon-xs" variant="ghost" aria-label="Edit" onClick={() => setEdit(s)}>
                      <Pencil />
                    </Button>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label="Delete"
                      onClick={async () => {
                        await api.snippetDelete(s.id)
                        useSnippets.setState({ list: list.filter((x) => x.id !== s.id) })
                      }}
                    >
                      <Trash2 />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  )
}

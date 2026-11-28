import { ArrowRightLeft, Play, Plus, ShieldAlert, ShieldCheck, Square, Trash2 } from "lucide-react"
import { useState } from "react"
import { create } from "zustand"
import { toast } from "sonner"
import { describeForward, ForwardRow, newForward } from "@/components/forwards-editor"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { api, errorMessage, type ForwardSpec } from "@/lib/api"
import { getSession, useSessions } from "@/lib/session"
import { useApp } from "@/lib/store"
import { cn } from "@/lib/utils"

const useInfo = create<{ open: boolean; sessionId: string | null }>(() => ({ open: false, sessionId: null }))

export function openSessionInfo(sessionId: string) {
  useInfo.setState({ open: true, sessionId })
}

/** Connection details and live port forwards for one session. */
export function SessionFlyout() {
  const { open, sessionId } = useInfo()
  const meta = useSessions((s) => (sessionId ? s.meta[sessionId] : undefined))
  const [draft, setDraft] = useState<ForwardSpec | null>(null)
  const backendId = getSession(sessionId)?.backendId ?? null
  const info = meta?.info

  const start = async (spec: ForwardSpec) => {
    if (!backendId) return
    try {
      await api.forwardStart(backendId, spec)
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }
  const saveToHost = async (spec: ForwardSpec) => {
    const hostId = meta?.target.hostId
    const host = useApp.getState().hosts.find((h) => h.id === hostId)
    if (!host) return
    await api.hostSave({ ...host, forwards: [...(host.forwards ?? []).filter((f) => f.id !== spec.id), spec] })
    await useApp.getState().refreshHosts()
    toast.success(`Saved to ${host.name}`)
  }

  return (
    <Sheet open={open} onOpenChange={(o) => useInfo.setState({ open: o })}>
      <SheetContent side="left" className="w-[420px] gap-0 sm:max-w-[420px]">
        <SheetHeader className="border-b">
          <SheetTitle>{meta?.target.name ?? "Session"}</SheetTitle>
          <SheetDescription className="font-mono text-xs">
            {meta ? `${meta.user || meta.target.username}@${meta.target.address}:${meta.target.port}` : ""}
          </SheetDescription>
        </SheetHeader>
        <div className="flex-1 space-y-6 overflow-y-auto p-4 text-sm">
          {meta && (
            <section className="space-y-2">
              <h3 className="text-xs font-medium text-muted-foreground">Connection</h3>
              {info ? (
                <>
                  <div
                    className={cn(
                      "flex items-start gap-2 rounded-md border p-2.5 text-xs",
                      info.postQuantum ? "border-success/40 bg-success/10" : "border-signal/40 bg-signal-subtle"
                    )}
                  >
                    {info.postQuantum ? <ShieldCheck className="size-4 shrink-0 text-success" /> : <ShieldAlert className="size-4 shrink-0 text-signal-text" />}
                    <span>
                      {info.postQuantum
                        ? "Post-quantum key exchange. Recorded traffic can't be decrypted later by a quantum computer."
                        : "Classic key exchange. The server doesn't offer a post-quantum method (OpenSSH 9.9 or later does)."}
                    </span>
                  </div>
                  <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
                    <dt className="text-muted-foreground">Server</dt>
                    <dd className="selectable font-mono break-all">{info.server}</dd>
                    <dt className="text-muted-foreground">Key exchange</dt>
                    <dd className="font-mono">{info.kex}</dd>
                    <dt className="text-muted-foreground">Cipher</dt>
                    <dd className="font-mono">{info.cipher}</dd>
                    {!info.cipher.includes("poly1305") && !info.cipher.includes("gcm") && (
                      <>
                        <dt className="text-muted-foreground">MAC</dt>
                        <dd className="font-mono">{info.mac}</dd>
                      </>
                    )}
                    <dt className="text-muted-foreground">Host key</dt>
                    <dd className="font-mono">{info.hostKey}</dd>
                    {meta.via.length > 0 && (
                      <>
                        <dt className="text-muted-foreground">Through</dt>
                        <dd>{meta.via.join(" → ")}</dd>
                      </>
                    )}
                  </dl>
                </>
              ) : (
                <p className="text-xs text-muted-foreground">{meta.status === "connected" ? "No details yet." : "Not connected."}</p>
              )}
            </section>
          )}

          <section className="space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-medium text-muted-foreground">Port forwarding</h3>
              {!draft && meta?.status === "connected" && (
                <Button size="xs" variant="outline" onClick={() => setDraft(newForward())}>
                  <Plus /> New
                </Button>
              )}
            </div>
            {draft && (
              <div className="space-y-2">
                <ForwardRow f={draft} onChange={(p) => setDraft({ ...draft, ...p })} hideAutoStart />
                <div className="flex justify-end gap-2">
                  <Button size="xs" variant="ghost" onClick={() => setDraft(null)}>
                    Cancel
                  </Button>
                  {meta?.target.hostId && (
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={async () => {
                        await saveToHost(draft)
                        await start(draft)
                        setDraft(null)
                      }}
                    >
                      Start and save to host
                    </Button>
                  )}
                  <Button
                    size="xs"
                    onClick={async () => {
                      await start({ ...draft, autoStart: false })
                      setDraft(null)
                    }}
                  >
                    <Play /> Start
                  </Button>
                </div>
              </div>
            )}
            {meta?.forwards.length === 0 && !draft && (
              <p className="text-xs text-muted-foreground">No forwards. Add one here for this session, or save them on the host.</p>
            )}
            <div className="space-y-1.5">
              {meta?.forwards.map((f) => (
                <div key={f.spec.id} className="flex items-center gap-2 rounded-md border bg-card px-2.5 py-2">
                  <ArrowRightLeft className={cn("size-4 shrink-0", f.active ? "text-success" : "text-muted-foreground")} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-mono text-xs">{describeForward(f.spec)}</div>
                    <div className={cn("truncate text-xs", f.error ? "text-destructive" : "text-muted-foreground")}>
                      {f.error ?? (f.active ? `Active${f.connections ? ` · ${f.connections} open` : ""}` : "Stopped")}
                    </div>
                  </div>
                  {f.spec.kind === "dynamic" && f.active && <Badge variant="tag">SOCKS5</Badge>}
                  {f.active ? (
                    <Button size="icon-sm" variant="ghost" aria-label="Stop" onClick={() => backendId && api.forwardStop(backendId, f.spec.id, false)}>
                      <Square />
                    </Button>
                  ) : (
                    <Button size="icon-sm" variant="ghost" aria-label="Start" onClick={() => start(f.spec)} disabled={meta.status !== "connected"}>
                      <Play />
                    </Button>
                  )}
                  <Button size="icon-sm" variant="ghost" aria-label="Remove" onClick={() => backendId && api.forwardStop(backendId, f.spec.id, true)}>
                    <Trash2 />
                  </Button>
                </div>
              ))}
            </div>
          </section>
        </div>
      </SheetContent>
    </Sheet>
  )
}

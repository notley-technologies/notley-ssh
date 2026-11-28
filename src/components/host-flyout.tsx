import { KeyRound, Plug, Trash2 } from "lucide-react"
import { ForwardsEditor } from "@/components/forwards-editor"
import { useEffect, useMemo, useState } from "react"
import { create } from "zustand"
import { toast } from "sonner"
import { SelectMenu } from "@/components/notley/select-menu"
import { Button } from "@/components/ui/button"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { connectHost } from "@/lib/actions"
import { api, errorMessage, type AuthMethod, type Host } from "@/lib/api"
import { useApp } from "@/lib/store"
import { cn } from "@/lib/utils"

export const HOST_COLORS = ["", "#ef4444", "#f97316", "#eab308", "#22c55e", "#14b8a6", "#3b82f6", "#8b5cf6", "#ec4899"]

type FlyoutState = { open: boolean; host: Host | null }
const useHostFlyout = create<FlyoutState>(() => ({ open: false, host: null }))

export function editHost(host?: Partial<Host>) {
  useHostFlyout.setState({
    open: true,
    host: {
      id: "",
      name: "",
      group: "",
      address: "",
      port: 22,
      username: "",
      auth: "ask",
      credentialId: null,
      keyId: null,
      color: null,
      notes: "",
      jumpHostId: null,
      forwards: [],
      startup: "",
      production: false,
      tmux: false,
      ...host,
    } as Host,
  })
}

const NEW = "__new__"

/** Add or edit a host. A left fly-out, per the Notley design language. */
export function HostFlyout() {
  const { open, host } = useHostFlyout()
  const credentials = useApp((s) => s.credentials)
  const keys = useApp((s) => s.keys)
  const hosts = useApp((s) => s.hosts)
  const [h, setH] = useState<Host | null>(host)
  const [newPassword, setNewPassword] = useState("")
  const [busy, setBusy] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)

  useEffect(() => {
    setH(host)
    setNewPassword("")
    setConfirmDelete(false)
  }, [host])

  const groups = useMemo(() => [...new Set(hosts.map((x) => x.group).filter(Boolean))].sort(), [hosts])
  if (!h) return null
  const set = (p: Partial<Host>) => setH({ ...h, ...p })
  const editing = !!h.id

  async function save(connect: boolean) {
    if (!h) return
    if (!h.address.trim()) return toast.error("Enter a host name or IP address")
    setBusy(true)
    try {
      let next = { ...h }
      if (next.auth === "password" && (next.credentialId === NEW || !next.credentialId)) {
        if (!newPassword) {
          setBusy(false)
          return toast.error("Enter the password to save, or choose “Ask every time”")
        }
        const cred = await api.credentialSave({
          name: `${next.username || "user"}@${next.name || next.address}`,
          username: next.username,
          password: newPassword,
        })
        next = { ...next, credentialId: cred.id }
      }
      if (next.auth === "key" && !next.keyId) {
        setBusy(false)
        return toast.error("Choose a key, or add one on the SSH keys page")
      }
      const saved = await api.hostSave(next)
      await useApp.getState().loadData()
      useHostFlyout.setState({ open: false })
      toast.success(editing ? "Host saved" : "Host added")
      if (connect) connectHost(saved)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  async function remove() {
    if (!h?.id) return
    if (!confirmDelete) return setConfirmDelete(true)
    await api.hostDelete(h.id)
    await useApp.getState().refreshHosts()
    useHostFlyout.setState({ open: false })
    toast("Host deleted")
  }

  const credOptions = [
    ...credentials.map((c) => ({ value: c.id, label: `${c.name} (${c.username || "no user"})` })),
    { value: NEW, label: "New password…" },
  ]
  const credentialChoice = h.credentialId && credentials.some((c) => c.id === h.credentialId) ? h.credentialId : NEW

  return (
    <Sheet open={open} onOpenChange={(o) => useHostFlyout.setState({ open: o })}>
      <SheetContent side="left" className="w-[400px] gap-0 sm:max-w-[400px]">
        <SheetHeader className="border-b">
          <SheetTitle>{editing ? "Edit host" : "New host"}</SheetTitle>
          <SheetDescription>Saved in your encrypted vault.</SheetDescription>
        </SheetHeader>
        <form
          className="min-h-0 flex-1 overflow-y-auto p-4"
          onSubmit={(e) => {
            e.preventDefault()
            save(false)
          }}
        >
          <FieldGroup className="gap-4">
            <div className="grid grid-cols-[1fr_88px] gap-3">
              <Field>
                <FieldLabel htmlFor="h-addr">Host</FieldLabel>
                <Input
                  id="h-addr"
                  autoFocus
                  placeholder="server.example.com or 10.0.0.5"
                  value={h.address}
                  onChange={(e) => set({ address: e.target.value })}
                  spellCheck={false}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="h-port">Port</FieldLabel>
                <Input
                  id="h-port"
                  inputMode="numeric"
                  value={h.port || ""}
                  onChange={(e) => set({ port: Number(e.target.value.replace(/\D/g, "")) || 0 })}
                />
              </Field>
            </div>
            <Field>
              <FieldLabel htmlFor="h-name">Name</FieldLabel>
              <Input id="h-name" placeholder={h.address || "Production web"} value={h.name} onChange={(e) => set({ name: e.target.value })} />
            </Field>
            <Field>
              <FieldLabel htmlFor="h-user">Username</FieldLabel>
              <Input
                id="h-user"
                placeholder="Leave empty to be asked"
                value={h.username}
                onChange={(e) => set({ username: e.target.value })}
                spellCheck={false}
                autoComplete="off"
              />
            </Field>

            <Field>
              <FieldLabel>Sign in with</FieldLabel>
              <ToggleGroup
                type="single"
                variant="outline"
                value={h.auth}
                onValueChange={(v) => v && set({ auth: v as AuthMethod })}
                className="w-full"
              >
                <ToggleGroupItem value="ask" className="flex-auto px-3">
                  Ask
                </ToggleGroupItem>
                <ToggleGroupItem value="password" className="flex-auto px-3">
                  Password
                </ToggleGroupItem>
                <ToggleGroupItem value="key" className="flex-auto px-3">
                  SSH key
                </ToggleGroupItem>
                <ToggleGroupItem value="agent" className="flex-auto px-3">
                  Agent
                </ToggleGroupItem>
              </ToggleGroup>
              <FieldDescription>
                {h.auth === "ask" && "Tries your SSH agent's keys, then asks for a password."}
                {h.auth === "password" && "Uses a password saved in the vault."}
                {h.auth === "key" && "Uses a key stored in the vault."}
                {h.auth === "agent" &&
                  "Uses keys held by your system's SSH agent (OpenSSH agent or Pageant on Windows, ssh-agent elsewhere). Keys never enter the vault."}
              </FieldDescription>
            </Field>

            {h.auth === "password" && (
              <>
                <Field>
                  <FieldLabel>Credential</FieldLabel>
                  <SelectMenu value={credentialChoice} onValueChange={(v) => set({ credentialId: v })} options={credOptions} />
                </Field>
                {credentialChoice === NEW && (
                  <Field>
                    <FieldLabel htmlFor="h-pass">Password</FieldLabel>
                    <Input id="h-pass" type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} autoComplete="new-password" />
                    <FieldDescription>Encrypted in the vault. It never leaves the app's secure core.</FieldDescription>
                  </Field>
                )}
              </>
            )}
            {h.auth === "key" && (
              <Field>
                <FieldLabel>Key</FieldLabel>
                {keys.length ? (
                  <SelectMenu
                    value={h.keyId ?? ""}
                    onValueChange={(v) => set({ keyId: v })}
                    placeholder="Choose a key"
                    options={keys.map((k) => ({ value: k.id, label: `${k.name} · ${k.algorithm}` }))}
                  />
                ) : (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      useHostFlyout.setState({ open: false })
                      useApp.getState().setView("keys")
                    }}
                  >
                    <KeyRound /> Add a key first
                  </Button>
                )}
              </Field>
            )}

            <Field>
              <FieldLabel>Jump host</FieldLabel>
              <SelectMenu
                value={h.jumpHostId ?? ""}
                onValueChange={(v) => set({ jumpHostId: v || null })}
                options={[
                  { value: "", label: "None: connect directly" },
                  ...hosts.filter((x) => x.id !== h.id).map((x) => ({ value: x.id, label: `${x.name} (${x.address})` })),
                ]}
              />
              <FieldDescription>Connect through another saved host first, like ssh -J. Jump hosts can chain.</FieldDescription>
            </Field>

            <ForwardsEditor value={h.forwards ?? []} onChange={(forwards) => set({ forwards })} />

            <Field>
              <FieldLabel htmlFor="h-startup">Startup commands</FieldLabel>
              <Textarea
                id="h-startup"
                rows={2}
                value={h.startup ?? ""}
                onChange={(e) => set({ startup: e.target.value })}
                placeholder={"cd /srv/app\ntmux attach || tmux new"}
                className="font-mono text-xs"
                spellCheck={false}
              />
              <FieldDescription>Typed into the shell after you log in, one line at a time. Lines starting with # are skipped.</FieldDescription>
            </Field>

            <label className="flex items-start gap-3 rounded-md border p-3">
              <Switch checked={!!h.tmux} onCheckedChange={(v) => set({ tmux: v })} className="mt-0.5" />
              <span className="text-sm">
                <span className="font-medium">Keep sessions running on the server</span>
                <span className="block text-xs text-muted-foreground">
                  Runs the shell inside tmux, so a dropped connection doesn't stop what you were running. Reconnecting picks up where you left off.
                  Needs tmux on the server; without it you get a normal shell.
                </span>
              </span>
            </label>

            <label className="flex items-start gap-3 rounded-md border border-destructive/30 bg-destructive/5 p-3">
              <Switch checked={!!h.production} onCheckedChange={(v) => set({ production: v })} className="mt-0.5" />
              <span className="text-sm">
                <span className="font-medium">Production</span>
                <span className="block text-xs text-muted-foreground">
                  Marks the host in red everywhere, and asks before pastes, snippets and broadcast reach it.
                </span>
              </span>
            </label>

            <Field>
              <FieldLabel htmlFor="h-group">Folder</FieldLabel>
              <Input id="h-group" placeholder="e.g. Production" value={h.group} onChange={(e) => set({ group: e.target.value })} />
              {groups.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {groups.map((g) => (
                    <button
                      type="button"
                      key={g}
                      onClick={() => set({ group: g })}
                      className={cn("rounded-sm border px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-muted", h.group === g && "bg-muted text-foreground")}
                    >
                      {g}
                    </button>
                  ))}
                </div>
              )}
            </Field>
            <Field>
              <FieldLabel>Color</FieldLabel>
              <div className="flex gap-1.5">
                {HOST_COLORS.map((c) => (
                  <button
                    type="button"
                    key={c || "none"}
                    aria-label={c || "No color"}
                    onClick={() => set({ color: c || null })}
                    className={cn(
                      "size-6 rounded-full border-2 border-transparent",
                      (h.color ?? "") === c && "border-foreground",
                      !c && "border-dashed border-muted-foreground/50"
                    )}
                    style={c ? { backgroundColor: c } : undefined}
                  />
                ))}
              </div>
            </Field>
            <Field>
              <FieldLabel htmlFor="h-notes">Notes</FieldLabel>
              <Textarea id="h-notes" rows={3} value={h.notes} onChange={(e) => set({ notes: e.target.value })} />
            </Field>
          </FieldGroup>
          <button type="submit" hidden />
        </form>
        <SheetFooter className="flex-row border-t">
          {editing && (
            <Button variant="destructive" onClick={remove} disabled={busy}>
              <Trash2 /> {confirmDelete ? "Really delete?" : "Delete"}
            </Button>
          )}
          <div className="flex-1" />
          <Button variant="outline" onClick={() => save(false)} disabled={busy}>
            Save
          </Button>
          <Button variant="signal" onClick={() => save(true)} disabled={busy}>
            <Plug /> Save and connect
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}

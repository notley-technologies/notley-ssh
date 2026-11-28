import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog"
import { Download, KeySquare, Lock, Pencil, Plus, ShieldCheck, Trash2, Upload, UserRound } from "lucide-react"
import { useEffect, useState } from "react"
import { toast } from "sonner"
import { Page, Row, Section } from "@/components/pages/page"
import { PasskeysSection } from "@/components/passkeys-section"
import { SelectMenu } from "@/components/notley/select-menu"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Spinner } from "@/components/ui/spinner"
import { api, errorMessage, type Credential, type KnownHost } from "@/lib/api"
import { useSettings } from "@/lib/settings"
import { useApp } from "@/lib/store"

type Flyout = { kind: "credential"; c?: Credential } | { kind: "password" } | { kind: "restore" } | null

export function VaultPage() {
  const credentials = useApp((s) => s.credentials)
  const hosts = useApp((s) => s.hosts)
  const vault = useApp((s) => s.vault)
  const autoLock = useSettings((s) => s.autoLockMinutes)
  const lockWithWindows = useSettings((s) => s.lockWithWindows)
  const hideFromCapture = useSettings((s) => s.hideFromCapture)
  const [known, setKnown] = useState<KnownHost[]>([])
  const [flyout, setFlyout] = useState<Flyout>(null)
  const refreshKnown = () => api.knownHostList().then(setKnown).catch(() => {})
  useEffect(() => {
    refreshKnown()
  }, [])

  return (
    <Page
      title="Vault"
      intro="Everything sensitive (hosts, passwords, keys, trusted host keys and command history) is encrypted in one file on this device."
      actions={
        <Button variant="outline" onClick={() => api.vaultLock().finally(() => useApp.getState().locked())}>
          <Lock /> Lock now
        </Button>
      }
    >
      <Section
        title="Saved passwords"
        intro="Usernames and passwords you can attach to hosts. Passwords are never shown again after you save them."
        actions={
          <Button size="sm" variant="outline" onClick={() => setFlyout({ kind: "credential" })}>
            <Plus /> Add
          </Button>
        }
      >
        {credentials.length === 0 ? (
          <p className="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground">
            None yet. You can also save a password the first time you log in to a host.
          </p>
        ) : (
          <div className="divide-y rounded-md border bg-card">
            {credentials.map((c) => {
              const used = hosts.filter((h) => h.credentialId === c.id)
              return (
                <div key={c.id} className="flex items-center gap-3 px-4 py-2.5">
                  <UserRound className="size-4 text-muted-foreground" />
                  <div className="min-w-0 flex-1">
                    <div className="text-sm">{c.name}</div>
                    <div className="font-mono text-xs text-muted-foreground">
                      {c.username || "no username"} · {c.hasPassword ? "••••••••" : "no password"}
                      {used.length > 0 && <span className="font-sans"> · used by {used.map((h) => h.name).join(", ")}</span>}
                    </div>
                  </div>
                  <Button size="icon-sm" variant="ghost" aria-label="Edit" onClick={() => setFlyout({ kind: "credential", c })}>
                    <Pencil />
                  </Button>
                  <DeleteButton
                    onDelete={async () => {
                      await api.credentialDelete(c.id)
                      await useApp.getState().loadData()
                    }}
                  />
                </div>
              )
            })}
          </div>
        )}
      </Section>

      <PasskeysSection />

      <Section title="Trusted host keys" intro="Servers you've chosen to trust. If a server's key changes, you'll be warned before connecting.">
        {known.length === 0 ? (
          <p className="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground">No trusted hosts yet.</p>
        ) : (
          <div className="divide-y rounded-md border bg-card">
            {known.map((k) => (
              <div key={`${k.host}:${k.port}:${k.algorithm}`} className="flex items-center gap-3 px-4 py-2.5">
                <KeySquare className="size-4 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <div className="text-sm">
                    {k.host}
                    {k.port !== 22 && <span className="text-muted-foreground">:{k.port}</span>}
                  </div>
                  <div className="truncate font-mono text-xs text-muted-foreground">{k.fingerprint}</div>
                </div>
                <Badge variant="tag">{k.algorithm}</Badge>
                <DeleteButton
                  label="Forget"
                  onDelete={async () => {
                    await api.knownHostDelete(k)
                    refreshKnown()
                  }}
                />
              </div>
            ))}
          </div>
        )}
      </Section>

      <Section title="Security">
        <div className="rounded-md border bg-card px-4">
          <Row label="Master password" hint="Changing it re-wraps the vault key; nothing else is re-encrypted.">
            <Button size="sm" variant="outline" onClick={() => setFlyout({ kind: "password" })}>
              Change
            </Button>
          </Row>
          <Row label="Lock automatically" hint="After this long without keyboard or mouse activity. Open sessions stay connected.">
            <SelectMenu
              className="w-36"
              value={String(autoLock)}
              onValueChange={(v) => useSettings.getState().set({ autoLockMinutes: Number(v) })}
              options={[
                { value: "5", label: "5 minutes" },
                { value: "15", label: "15 minutes" },
                { value: "30", label: "30 minutes" },
                { value: "60", label: "1 hour" },
                { value: "240", label: "4 hours" },
                { value: "0", label: "Never" },
              ]}
            />
          </Row>
          <Row label="Lock when Windows locks" hint="Win+L, the screen saver lock, or sleep with sign-in. Open sessions stay connected.">
            <Switch checked={lockWithWindows} onCheckedChange={(v) => useSettings.getState().set({ lockWithWindows: v })} />
          </Row>
          <Row
            label="Hide from screenshots and screen sharing"
            hint="The window shows as black in screenshots, recordings and shared screens, so programs can't capture what's on it. You won't be able to screenshot it either."
          >
            <Switch checked={hideFromCapture} onCheckedChange={(v) => useSettings.getState().set({ hideFromCapture: v })} />
          </Row>
          <Row label="Command history" hint="Used for suggestions. Stored encrypted, per host.">
            <DeleteButton
              label="Clear all"
              onDelete={async () => {
                await api.historyClear()
                toast("History cleared. Open sessions keep theirs until they close")
              }}
            />
          </Row>
          <Row label="Backup" hint="Saves the encrypted vault file. It opens with the master password you have when you make it.">
            <Button
              size="sm"
              variant="outline"
              onClick={async () => {
                const path = await saveDialog({
                  title: "Back up the vault",
                  defaultPath: `notley-vault-${new Date().toISOString().slice(0, 10)}.ntv`,
                  filters: [{ name: "Notley vault", extensions: ["ntv"] }],
                })
                if (!path) return
                try {
                  await api.vaultBackup(path)
                  toast.success("Vault backed up")
                } catch (e) {
                  toast.error(errorMessage(e))
                }
              }}
            >
              <Download /> Back up…
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setFlyout({ kind: "restore" })}>
              <Upload /> Restore…
            </Button>
          </Row>
          <Row label="Encryption" hint={vault?.path}>
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <ShieldCheck className="size-4 text-success" /> Argon2id · XChaCha20-Poly1305 · HKDF-SHA256
            </div>
          </Row>
        </div>
      </Section>

      <Sheet open={!!flyout} onOpenChange={(o) => !o && setFlyout(null)}>
        <SheetContent side="left" className="w-[400px] gap-0 sm:max-w-[400px]">
          {flyout?.kind === "credential" && <CredentialForm c={flyout.c} onDone={() => setFlyout(null)} />}
          {flyout?.kind === "password" && <PasswordForm onDone={() => setFlyout(null)} />}
          {flyout?.kind === "restore" && <RestoreForm onDone={() => setFlyout(null)} />}
        </SheetContent>
      </Sheet>
    </Page>
  )
}

function DeleteButton({ onDelete, label = "Delete" }: { onDelete: () => Promise<void>; label?: string }) {
  const [confirm, setConfirm] = useState(false)
  return (
    <Button
      size="sm"
      variant="ghost"
      className="text-muted-foreground hover:text-destructive"
      onMouseLeave={() => setConfirm(false)}
      onClick={async () => {
        if (!confirm) return setConfirm(true)
        try {
          await onDelete()
        } catch (e) {
          toast.error(errorMessage(e))
        }
        setConfirm(false)
      }}
    >
      <Trash2 /> {confirm ? "Sure?" : label}
    </Button>
  )
}

function CredentialForm({ c, onDone }: { c?: Credential; onDone: () => void }) {
  const [name, setName] = useState(c?.name ?? "")
  const [username, setUsername] = useState(c?.username ?? "")
  const [password, setPassword] = useState("")
  const [busy, setBusy] = useState(false)
  async function save() {
    setBusy(true)
    try {
      await api.credentialSave({ id: c?.id, name, username, password: password ? password : c ? null : "" })
      await useApp.getState().refreshCredentials()
      toast.success("Saved")
      onDone()
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <SheetHeader className="border-b">
        <SheetTitle>{c ? "Edit saved password" : "Save a password"}</SheetTitle>
        <SheetDescription>Encrypted in the vault.</SheetDescription>
      </SheetHeader>
      <form
        className="flex-1 overflow-y-auto p-4"
        onSubmit={(e) => {
          e.preventDefault()
          save()
        }}
      >
        <FieldGroup className="gap-4">
          <Field>
            <FieldLabel htmlFor="c-name">Name</FieldLabel>
            <Input id="c-name" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Prod root" />
          </Field>
          <Field>
            <FieldLabel htmlFor="c-user">Username</FieldLabel>
            <Input id="c-user" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" spellCheck={false} />
          </Field>
          <Field>
            <FieldLabel htmlFor="c-pass">Password</FieldLabel>
            <Input id="c-pass" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
            {c?.hasPassword && <FieldDescription>Leave empty to keep the current password.</FieldDescription>}
          </Field>
        </FieldGroup>
        <button type="submit" hidden />
      </form>
      <SheetFooter className="border-t">
        <Button onClick={save} disabled={busy}>
          {busy && <Spinner />} Save
        </Button>
      </SheetFooter>
    </>
  )
}

function RestoreForm({ onDone }: { onDone: () => void }) {
  const [path, setPath] = useState("")
  const [password, setPassword] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  async function choose() {
    const p = await openDialog({ title: "Choose a vault backup", filters: [{ name: "Notley vault", extensions: ["ntv"] }] })
    if (typeof p === "string") setPath(p)
  }
  async function restore() {
    setBusy(true)
    setError("")
    try {
      await api.vaultRestore(path, password)
      await useApp.getState().loadData()
      toast.success("Vault restored. The previous one was kept next to it as vault.before-restore")
      onDone()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <SheetHeader className="border-b">
        <SheetTitle>Restore a backup</SheetTitle>
        <SheetDescription>Replaces everything in this vault with the backup. A copy of the current vault is kept.</SheetDescription>
      </SheetHeader>
      <form
        className="flex-1 overflow-y-auto p-4"
        onSubmit={(e) => {
          e.preventDefault()
          restore()
        }}
      >
        <FieldGroup className="gap-4">
          <Field>
            <FieldLabel>Backup file</FieldLabel>
            <div className="flex gap-2">
              <Input value={path} readOnly placeholder="No file chosen" className="font-mono text-xs" />
              <Button type="button" variant="outline" onClick={choose}>
                Choose…
              </Button>
            </div>
          </Field>
          <Field>
            <FieldLabel htmlFor="r-pass">The backup's master password</FieldLabel>
            <Input id="r-pass" type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
            <FieldDescription>After restoring, this becomes your master password.</FieldDescription>
          </Field>
          {error && <p className="text-sm text-destructive">{error}</p>}
        </FieldGroup>
        <button type="submit" hidden />
      </form>
      <SheetFooter className="border-t">
        <Button variant="destructive" onClick={restore} disabled={busy || !path || !password}>
          {busy && <Spinner />} Replace this vault
        </Button>
      </SheetFooter>
    </>
  )
}

function PasswordForm({ onDone }: { onDone: () => void }) {
  const [current, setCurrent] = useState("")
  const [next, setNext] = useState("")
  const [confirm, setConfirm] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  async function save() {
    setError("")
    if (next !== confirm) return setError("The new passwords don't match.")
    setBusy(true)
    try {
      await api.vaultChangePassword(current, next)
      toast.success("Master password changed")
      onDone()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <SheetHeader className="border-b">
        <SheetTitle>Change master password</SheetTitle>
        <SheetDescription>There's no way to recover a forgotten master password.</SheetDescription>
      </SheetHeader>
      <form
        className="flex-1 overflow-y-auto p-4"
        onSubmit={(e) => {
          e.preventDefault()
          save()
        }}
      >
        <FieldGroup className="gap-4">
          <Field>
            <FieldLabel htmlFor="p-cur">Current password</FieldLabel>
            <Input id="p-cur" type="password" autoFocus value={current} onChange={(e) => setCurrent(e.target.value)} />
          </Field>
          <Field>
            <FieldLabel htmlFor="p-new">New password</FieldLabel>
            <Input id="p-new" type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" />
          </Field>
          <Field>
            <FieldLabel htmlFor="p-conf">Confirm new password</FieldLabel>
            <Input id="p-conf" type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" />
          </Field>
          {error && <p className="text-sm text-destructive">{error}</p>}
        </FieldGroup>
        <button type="submit" hidden />
      </form>
      <SheetFooter className="border-t">
        <Button onClick={save} disabled={busy || !current || next.length < 8}>
          {busy && <Spinner />} Change password
        </Button>
      </SheetFooter>
    </>
  )
}

import { Fingerprint, Plus, Trash2 } from "lucide-react"
import { useEffect, useState } from "react"
import { toast } from "sonner"
import { Section } from "@/components/pages/page"
import { Button } from "@/components/ui/button"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Spinner } from "@/components/ui/spinner"
import { api, errorMessage, type Passkey } from "@/lib/api"

const when = (t?: number | null) => (t ? new Date(t * 1000).toLocaleDateString() : "never")

/** Passkeys that unlock the vault, on the Vault page. */
export function PasskeysSection() {
  const [supported, setSupported] = useState<boolean | null>(null)
  const [list, setList] = useState<Passkey[]>([])
  const [adding, setAdding] = useState(false)
  const [confirm, setConfirm] = useState<string | null>(null)

  const refresh = () => api.passkeyList().then(setList).catch(() => {})
  useEffect(() => {
    api.passkeyStatus().then((s) => setSupported(s.supported)).catch(() => setSupported(false))
    refresh()
  }, [])

  if (supported === null) return null
  return (
    <Section
      title="Passkeys"
      intro="Unlock with Windows Hello, a security key such as a YubiKey, or your phone, instead of typing the master password. The master password keeps working."
      actions={
        supported && (
          <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
            <Plus /> Add passkey
          </Button>
        )
      }
    >
      {!supported ? (
        <p className="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground">
          Unlocking with a passkey is available on Windows 11 and recent Windows 10 for now.
        </p>
      ) : list.length === 0 ? (
        <p className="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground">
          No passkeys yet. Each one gets its own encrypted copy of the vault key, so you can remove one without affecting the others.
        </p>
      ) : (
        <div className="divide-y rounded-md border bg-card">
          {list.map((p) => (
            <div key={p.id} className="flex items-center gap-3 px-4 py-2.5">
              <Fingerprint className="size-4 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <div className="text-sm">{p.name}</div>
                <div className="text-xs text-muted-foreground">
                  Added {when(p.created)} · last used {when(p.lastUsed)}
                </div>
              </div>
              <Button
                size="sm"
                variant="ghost"
                className="text-muted-foreground hover:text-destructive"
                onMouseLeave={() => setConfirm(null)}
                onClick={async () => {
                  if (confirm !== p.id) return setConfirm(p.id)
                  try {
                    await api.passkeyRemove(p.id)
                    setConfirm(null)
                    refresh()
                  } catch (e) {
                    toast.error(errorMessage(e))
                  }
                }}
              >
                <Trash2 /> {confirm === p.id ? "Sure?" : "Remove"}
              </Button>
            </div>
          ))}
        </div>
      )}
      <Sheet open={adding} onOpenChange={setAdding}>
        <SheetContent side="left" className="w-[420px] gap-0 sm:max-w-[420px]">
          {adding && (
            <AddPasskey
              onDone={() => {
                setAdding(false)
                refresh()
              }}
            />
          )}
        </SheetContent>
      </Sheet>
    </Section>
  )
}

function AddPasskey({ onDone }: { onDone: () => void }) {
  const [name, setName] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  async function add() {
    setBusy(true)
    setError("")
    try {
      const p = await api.passkeyAdd(name)
      toast.success(`${p.name} can now unlock the vault`)
      onDone()
    } catch (e) {
      const msg = errorMessage(e)
      if (msg !== "Cancelled.") setError(msg)
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <SheetHeader className="border-b">
        <SheetTitle>Add a passkey</SheetTitle>
        <SheetDescription>Windows will ask which authenticator to use.</SheetDescription>
      </SheetHeader>
      <form
        className="flex-1 space-y-4 overflow-y-auto p-4"
        onSubmit={(e) => {
          e.preventDefault()
          add()
        }}
      >
        <FieldGroup className="gap-4">
          <Field>
            <FieldLabel htmlFor="pk-name">Name</FieldLabel>
            <Input id="pk-name" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="YubiKey, Windows Hello, Pixel…" />
            <FieldDescription>So you can tell your passkeys apart later.</FieldDescription>
          </Field>
        </FieldGroup>
        <ol className="list-inside list-decimal space-y-1 text-sm text-muted-foreground">
          <li>Windows asks you to create the passkey: choose this device (Windows Hello), a security key, or a phone.</li>
          <li>It then asks once more to use it. That second step is what produces the key that unlocks the vault.</li>
        </ol>
        <p className="text-xs text-muted-foreground">
          The authenticator needs the PRF extension. Most security keys (YubiKey 5 and later) and current Android and iPhone passkeys have it. If one doesn't, you'll be told and nothing is saved.
        </p>
        {error && <p className="text-sm text-destructive">{error}</p>}
        <button type="submit" hidden />
      </form>
      <SheetFooter className="border-t">
        <Button variant="signal" onClick={add} disabled={busy}>
          {busy ? <Spinner /> : <Fingerprint />} {busy ? "Follow the Windows prompt…" : "Create passkey"}
        </Button>
      </SheetFooter>
    </>
  )
}

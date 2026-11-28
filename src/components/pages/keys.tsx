import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog"
import { Copy, Download, FileKey2, FolderSearch, KeyRound, Plus, Sparkles, Trash2, Upload, Usb } from "lucide-react"
import { useEffect, useState } from "react"
import { toast } from "sonner"
import { Page, Section } from "@/components/pages/page"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { api, errorCode, errorMessage, type FoundKey, type SshKey } from "@/lib/api"
import { copyText } from "@/lib/clipboard"
import { useApp } from "@/lib/store"

type Flyout = { kind: "generate" } | { kind: "import"; found?: FoundKey } | { kind: "export"; key: SshKey } | null

export function KeysPage() {
  const keys = useApp((s) => s.keys)
  const [found, setFound] = useState<FoundKey[]>([])
  const [flyout, setFlyout] = useState<Flyout>(null)

  useEffect(() => {
    api.keyScan().then(setFound).catch(() => setFound([]))
  }, [keys.length])

  const known = new Set(keys.map((k) => k.fingerprint))
  const importable = found.filter((f) => !f.fingerprint || !known.has(f.fingerprint))

  return (
    <Page
      title="SSH keys"
      intro="Keys live in your encrypted vault. Private keys never leave it unless you export them."
      actions={
        <>
          <Button variant="outline" onClick={() => setFlyout({ kind: "import" })}>
            <Upload /> Import
          </Button>
          <Button variant="signal" onClick={() => setFlyout({ kind: "generate" })}>
            <Sparkles /> Generate key
          </Button>
        </>
      }
    >
      {importable.length > 0 && (
        <Section title="Found on this computer" intro="Keys in your ~/.ssh folder. Import them to use them here.">
          <div className="grid gap-2">
            {importable.map((f) => (
              <div key={f.path} className="flex items-center gap-3 rounded-md border bg-card px-4 py-3">
                <FolderSearch className="size-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium">{f.name}</div>
                  <div className="truncate font-mono text-xs text-muted-foreground">{f.path}</div>
                </div>
                <Badge variant="outline">{f.algorithm}</Badge>
                {f.encrypted && <Badge variant="secondary">Passphrase</Badge>}
                <Button size="sm" variant="outline" onClick={() => setFlyout({ kind: "import", found: f })}>
                  Import
                </Button>
              </div>
            ))}
          </div>
        </Section>
      )}

      <Section title="Your keys">
        {keys.length === 0 ? (
          <div className="rounded-md border border-dashed p-10 text-center text-sm text-muted-foreground">
            <KeyRound className="mx-auto mb-3 size-6" />
            <p className="mb-4">No keys yet. Generate one (Ed25519 is the best default) or import an existing key.</p>
            <Button variant="outline" onClick={() => setFlyout({ kind: "generate" })}>
              <Plus /> Generate a key
            </Button>
          </div>
        ) : (
          <div className="grid gap-3">
            {keys.map((k) => (
              <KeyCard key={k.id} k={k} onExport={() => setFlyout({ kind: "export", key: k })} />
            ))}
          </div>
        )}
      </Section>

      <Sheet open={!!flyout} onOpenChange={(o) => !o && setFlyout(null)}>
        <SheetContent side="left" className="w-[420px] gap-0 sm:max-w-[420px]">
          {flyout?.kind === "generate" && <GenerateForm onDone={() => setFlyout(null)} />}
          {flyout?.kind === "import" && <ImportForm found={flyout.found} onDone={() => setFlyout(null)} />}
          {flyout?.kind === "export" && <ExportForm k={flyout.key} onDone={() => setFlyout(null)} />}
        </SheetContent>
      </Sheet>
    </Page>
  )
}

function KeyCard({ k, onExport }: { k: SshKey; onExport: () => void }) {
  const [confirm, setConfirm] = useState(false)
  const [name, setName] = useState(k.name)
  const hosts = useApp((s) => s.hosts.filter((h) => h.keyId === k.id))
  return (
    <div className="ticks rounded-md border bg-card p-4">
      <div className="mb-3 flex items-start gap-3">
        <FileKey2 className="mt-1 size-5 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => name.trim() && name !== k.name && api.keyRename(k.id, name).then(() => useApp.getState().refreshKeys())}
            className="w-full bg-transparent text-sm font-medium outline-none focus:underline"
            aria-label="Key name"
          />
          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <Badge variant="tag">{k.algorithm}</Badge>
            <span className="font-mono">{k.fingerprint}</span>
            {k.comment && <span>· {k.comment}</span>}
            <span>· {k.source === "generated" ? "Generated" : "Imported"} {new Date(k.created * 1000).toLocaleDateString()}</span>
            {hosts.length > 0 && <span>· Used by {hosts.map((h) => h.name).join(", ")}</span>}
          </div>
        </div>
      </div>
      <pre className="selectable mb-3 overflow-x-auto rounded-sm bg-muted px-3 py-2 font-mono text-xs whitespace-pre-wrap break-all text-muted-foreground">
        {k.publicKey}
      </pre>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            copyText(k.publicKey)
            toast.success("Public key copied. Paste it into the server's ~/.ssh/authorized_keys")
          }}
        >
          <Copy /> Copy public key
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            copyText(`mkdir -p ~/.ssh && chmod 700 ~/.ssh && echo '${k.publicKey}' >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys`)
            toast.success("Install command copied. Run it on the server once, and this key will work there")
          }}
        >
          <Copy /> Copy install command
        </Button>
        <Button size="sm" variant="ghost" onClick={onExport}>
          <Download /> Export
        </Button>
        <div className="flex-1" />
        <Button
          size="sm"
          variant="destructive"
          onClick={async () => {
            if (!confirm) return setConfirm(true)
            await api.keyDelete(k.id)
            await useApp.getState().loadData()
            toast("Key deleted")
          }}
          onMouseLeave={() => setConfirm(false)}
        >
          <Trash2 /> {confirm ? "Really delete?" : "Delete"}
        </Button>
      </div>
    </div>
  )
}

const KINDS = [
  { value: "ed25519", label: "Ed25519", hint: "Fast, small and secure. The best choice for almost every server." },
  { value: "ecdsa-p256", label: "ECDSA P-256", hint: "For systems that require NIST curves." },
  { value: "rsa-4096", label: "RSA 4096", hint: "For older servers that don't support Ed25519. Takes a few seconds." },
]

function GenerateForm({ onDone }: { onDone: () => void }) {
  const [name, setName] = useState("")
  const [kind, setKind] = useState("ed25519")
  const [where, setWhere] = useState<"computer" | "security-key">("computer")
  const [skKind, setSkKind] = useState("sk-ecdsa")
  const [requirePin, setRequirePin] = useState(false)
  const [comment, setComment] = useState("notley-ssh")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const onKey = where === "security-key"
  async function go() {
    setBusy(true)
    setError("")
    try {
      const k = onKey
        ? await api.keyGenerate(name || "Security key", skKind, comment, requirePin)
        : await api.keyGenerate(name || `${KINDS.find((x) => x.value === kind)?.label} key`, kind, comment)
      await useApp.getState().refreshKeys()
      copyText(k.publicKey)
      toast.success(onKey ? "Key created on your security key. The public key is on your clipboard" : "Key generated. The public key is on your clipboard")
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
        <SheetTitle>Generate a key</SheetTitle>
        <SheetDescription>
          {onKey
            ? "The private key is made inside your security key and never leaves it. Signing in needs the key plugged in and a touch."
            : "Created on this device with the operating system's secure random generator."}
        </SheetDescription>
      </SheetHeader>
      <div className="flex-1 overflow-y-auto p-4">
        <FieldGroup className="gap-4">
          <Field>
            <FieldLabel htmlFor="k-name">Name</FieldLabel>
            <Input id="k-name" autoFocus placeholder="Work laptop" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field>
            <FieldLabel>Where</FieldLabel>
            <ToggleGroup type="single" variant="outline" value={where} onValueChange={(v) => v && setWhere(v as typeof where)} className="w-full">
              <ToggleGroupItem value="computer" className="flex-auto px-3">
                On this computer
              </ToggleGroupItem>
              <ToggleGroupItem value="security-key" className="flex-auto px-3">
                <Usb /> On a security key
              </ToggleGroupItem>
            </ToggleGroup>
            {onKey && <FieldDescription>A YubiKey 5 or any FIDO2 key. Windows will ask you to touch it.</FieldDescription>}
          </Field>
          {onKey ? (
            <>
              <Field>
                <FieldLabel>Type</FieldLabel>
                <ToggleGroup type="single" variant="outline" value={skKind} onValueChange={(v) => v && setSkKind(v)} className="w-full">
                  <ToggleGroupItem value="sk-ecdsa" className="flex-auto px-3">
                    ECDSA
                  </ToggleGroupItem>
                  <ToggleGroupItem value="sk-ed25519" className="flex-auto px-3">
                    Ed25519
                  </ToggleGroupItem>
                </ToggleGroup>
                <FieldDescription>
                  {skKind === "sk-ecdsa"
                    ? "Works with every FIDO2 security key and OpenSSH 8.2 or later. Recommended."
                    : "Needs a key that supports Ed25519 (YubiKey firmware 5.2.3 or later) and OpenSSH 8.2 or later on the server."}
                </FieldDescription>
              </Field>
              <label className="flex items-start gap-3 rounded-md border p-3">
                <Switch checked={requirePin} onCheckedChange={setRequirePin} className="mt-0.5" />
                <span className="text-sm">
                  <span className="font-medium">Require the key's PIN too</span>
                  <span className="block text-xs text-muted-foreground">
                    Signing in asks for the security key's PIN as well as a touch, so a stolen key alone isn't enough. Servers need OpenSSH 8.4 or later.
                  </span>
                </span>
              </label>
            </>
          ) : (
            <Field>
              <FieldLabel>Type</FieldLabel>
              <ToggleGroup type="single" variant="outline" value={kind} onValueChange={(v) => v && setKind(v)} className="w-full">
                {KINDS.map((k) => (
                  <ToggleGroupItem key={k.value} value={k.value} className="flex-auto px-3">
                    {k.label}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
              <FieldDescription>{KINDS.find((k) => k.value === kind)?.hint}</FieldDescription>
            </Field>
          )}
          <Field>
            <FieldLabel htmlFor="k-comment">Comment</FieldLabel>
            <Input id="k-comment" value={comment} onChange={(e) => setComment(e.target.value)} className="font-mono" />
            <FieldDescription>Appears at the end of the public key, to tell keys apart on servers.</FieldDescription>
          </Field>
          {error && <p className="text-sm text-destructive">{error}</p>}
        </FieldGroup>
      </div>
      <SheetFooter className="border-t">
        <Button variant="signal" onClick={go} disabled={busy}>
          {busy ? <Spinner /> : onKey ? <Usb /> : <Sparkles />} {busy && onKey ? "Touch your security key…" : onKey ? "Create on security key" : "Generate"}
        </Button>
      </SheetFooter>
    </>
  )
}

function ImportForm({ found, onDone }: { found?: FoundKey; onDone: () => void }) {
  const [name, setName] = useState(found?.name ?? "")
  const [text, setText] = useState("")
  const [path, setPath] = useState(found?.path ?? "")
  const [passphrase, setPassphrase] = useState("")
  const [needPass, setNeedPass] = useState(!!found?.encrypted)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")

  async function choose() {
    const p = await openDialog({ multiple: false, directory: false, title: "Choose a private key" })
    if (typeof p === "string") {
      setPath(p)
      setText("")
      if (!name) setName(p.split(/[\\/]/).pop() ?? "")
    }
  }

  async function go() {
    setBusy(true)
    setError("")
    try {
      await api.keyImport({ name, text: text || undefined, path: text ? undefined : path || undefined, passphrase: passphrase || undefined })
      await useApp.getState().refreshKeys()
      toast.success("Key imported into the vault")
      onDone()
    } catch (e) {
      if (errorCode(e) === "PASSPHRASE_REQUIRED") {
        setNeedPass(true)
        setError("This key is protected. Enter its passphrase.")
      } else setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <SheetHeader className="border-b">
        <SheetTitle>Import a key</SheetTitle>
        <SheetDescription>OpenSSH, PKCS#8 and PEM private keys. Passphrase-protected keys are decrypted once, then protected by the vault.</SheetDescription>
      </SheetHeader>
      <div className="flex-1 overflow-y-auto p-4">
        <FieldGroup className="gap-4">
          <Field>
            <FieldLabel htmlFor="i-name">Name</FieldLabel>
            <Input id="i-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="id_ed25519" />
          </Field>
          <Field>
            <FieldLabel>From a file</FieldLabel>
            <div className="flex gap-2">
              <Input value={path} readOnly placeholder="No file chosen" className="font-mono text-xs" />
              <Button variant="outline" onClick={choose}>
                Choose…
              </Button>
            </div>
          </Field>
          <Field>
            <FieldLabel htmlFor="i-text">Or paste it</FieldLabel>
            <Textarea
              id="i-text"
              rows={6}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
              className="font-mono text-xs"
              spellCheck={false}
            />
          </Field>
          {needPass && (
            <Field>
              <FieldLabel htmlFor="i-pass">Passphrase</FieldLabel>
              <Input id="i-pass" type="password" autoFocus value={passphrase} onChange={(e) => setPassphrase(e.target.value)} />
            </Field>
          )}
          {error && <p className="text-sm text-destructive">{error}</p>}
        </FieldGroup>
      </div>
      <SheetFooter className="border-t">
        <Button variant="signal" onClick={go} disabled={busy || (!text.trim() && !path)}>
          {busy ? <Spinner /> : <Upload />} Import
        </Button>
      </SheetFooter>
    </>
  )
}

function ExportForm({ k, onDone }: { k: SshKey; onDone: () => void }) {
  const [passphrase, setPassphrase] = useState("")
  const [confirm, setConfirm] = useState("")
  const [master, setMaster] = useState("")
  const [masterError, setMasterError] = useState("")
  const [busy, setBusy] = useState(false)
  const base = k.name.replace(/[^\w.-]+/g, "_") || "id_key"

  async function exportPublic() {
    const path = await saveDialog({ defaultPath: `${base}.pub`, title: "Save public key" })
    if (!path) return
    await api.keyExportPublic(k.id, path)
    toast.success("Public key saved")
  }
  async function exportPrivate() {
    if (passphrase !== confirm) return toast.error("The passphrases don't match")
    if (!master) return setMasterError("Enter your master password to export a private key.")
    const path = await saveDialog({ defaultPath: base, title: "Save private key" })
    if (!path) return
    setBusy(true)
    try {
      await api.keyExportPrivate(k.id, path, master, passphrase || undefined)
      setMaster("")
      toast.success(passphrase ? "Private key saved, encrypted with your passphrase" : "Private key saved")
      onDone()
    } catch (e) {
      const err = e as { code?: string }
      if (err?.code === "BAD_PASSWORD") setMasterError("That isn't your master password.")
      else toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <SheetHeader className="border-b">
        <SheetTitle>Export “{k.name}”</SheetTitle>
        <SheetDescription>Save the public key to share, or a copy of the private key in OpenSSH format.</SheetDescription>
      </SheetHeader>
      <div className="flex-1 space-y-6 overflow-y-auto p-4">
        <Button variant="outline" className="w-full" onClick={exportPublic}>
          <Download /> Save public key (.pub)
        </Button>
        <FieldGroup className="gap-4 border-t pt-6">
          <p className="text-sm text-muted-foreground">
            A private key file lets anyone who has it log in as you. Protect it with a passphrase.
          </p>
          <Field>
            <FieldLabel htmlFor="e-pass">Passphrase</FieldLabel>
            <Input id="e-pass" type="password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} />
          </Field>
          <Field>
            <FieldLabel htmlFor="e-pass2">Confirm passphrase</FieldLabel>
            <Input id="e-pass2" type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
            {!passphrase && <FieldDescription className="text-destructive">Without a passphrase, the file is saved unencrypted.</FieldDescription>}
          </Field>
          <Field data-invalid={!!masterError || undefined}>
            <FieldLabel htmlFor="e-master">Master password</FieldLabel>
            <Input
              id="e-master"
              type="password"
              autoComplete="off"
              value={master}
              aria-invalid={!!masterError || undefined}
              onChange={(e) => {
                setMaster(e.target.value)
                setMasterError("")
              }}
            />
            <FieldDescription className={masterError ? "text-destructive" : undefined}>
              {masterError || "Exporting a private key always asks for it, even while the vault is unlocked."}
            </FieldDescription>
          </Field>
        </FieldGroup>
      </div>
      <SheetFooter className="border-t">
        <Button onClick={exportPrivate} disabled={busy}>
          {busy ? <Spinner /> : <Download />} Save private key
        </Button>
      </SheetFooter>
    </>
  )
}
